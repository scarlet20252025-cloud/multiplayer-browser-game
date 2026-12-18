import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {WebSocket} from 'ws';
import {RoomRegistry, ROOM_BLOB_MAX_BYTES} from '../server/room-registry.mjs';
import {startRoomLobby} from '../server/room-lobby.mjs';

const PVZ2 = 'pvz2-gardendless';
const SECRET = 'PVZ2-ROOM-SAVE-SECRET-BLOB';
const pvz2Game = Object.freeze({
  id: PVZ2, title: '植物大战僵尸2 Gardendless', runtime: PVZ2, adapter: PVZ2, listed: true,
  capabilities: {authority: true, levelVote: true}, seats: 2, minSeats: 2,
  levels: [{id: 0, order: 0, type: 'coop', time: null, title: '神秘埃及 第 1 天', name: 'egypt1'}],
  dir: PVZ2, entryPath: '/pvz2-gardendless/index.html', serveRoot: path.resolve('local/private-games'),
  templeId: PVZ2, storagePrefix: PVZ2,
});

async function fixture(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pvz2-room-save-'));
  const file = path.join(dir, 'rooms.json');
  t.after(() => rm(dir, {recursive: true, force: true}));
  const registry = await new RoomRegistry({file}).load();
  return {dir, file, registry};
}

test('registry stores room save blobs with rev increments, persists them, and hides them from saves()/publicRoom()/list()', async t => {
  const {file, registry} = await fixture(t);
  const room = await registry.create({name: 'PvZ2存档房间', password: 'pass1234', gameId: PVZ2});
  assert.equal(registry.getRoomBlob(room.key, PVZ2), null);
  const first = await registry.setRoomBlob(room.key, PVZ2, {
    levelId: 'egypt1', [SECRET]: true,
    plants: [{id: 1, l: 2, c: 2}], sun: 500,
  });
  assert.equal(first.rev, 1);
  assert.ok(first.updatedAt);
  const got = registry.getRoomBlob(room.key, PVZ2);
  assert.equal(got.rev, 1);
  assert.deepEqual(got.data, {levelId: 'egypt1', [SECRET]: true, plants: [{id: 1, l: 2, c: 2}], sun: 500});

  // Public shapes stay byte-for-byte free of the blob payload.
  assert.equal(JSON.stringify(registry.saves(room.key)).includes(SECRET), false);
  assert.equal(JSON.stringify(registry.publicRoom(room.key)).includes(SECRET), false);
  assert.equal(JSON.stringify(registry.list()).includes(SECRET), false);
  assert.equal(JSON.stringify(registry.saves(room.key)), JSON.stringify({}));
  assert.equal(JSON.stringify(registry.publicRoom(room.key).saves), JSON.stringify({}));
  // The blob lives outside room.saves in a top-level blobs map.
  assert.equal(registry.data.rooms[room.key].saves[PVZ2], undefined);
  assert.equal(registry.data.blobs[room.key][PVZ2].rev, 1);
  // Persisted to the registry file and readable after a fresh load().
  assert.ok((await readFile(file, 'utf8')).includes(SECRET));
  const reloaded = await new RoomRegistry({file}).load();
  assert.deepEqual(reloaded.getRoomBlob(room.key, PVZ2).data, got.data);
  assert.equal(reloaded.getRoomBlob(room.key, PVZ2).rev, 1);

  // Second save (a raw string is accepted too) increments rev; returned object is a clone.
  const second = await registry.setRoomBlob(room.key, PVZ2, 'raw-save-string');
  assert.equal(second.rev, 2);
  assert.equal(registry.getRoomBlob(room.key, PVZ2).data, 'raw-save-string');
  got.data.sun = 1;
  assert.equal(registry.getRoomBlob(room.key, PVZ2).data.sun, undefined, 'caller cannot mutate the stored object');
  const frozen = await new RoomRegistry({file}).load();
  assert.equal(frozen.getRoomBlob(room.key, PVZ2).data, 'raw-save-string');
  assert.equal(frozen.getRoomBlob(room.key, PVZ2).rev, 2);
});

test('registry validates blob type/size and room/game ids', async t => {
  const {registry} = await fixture(t);
  const room = await registry.create({name: '校验房间', gameId: PVZ2});
  await assert.rejects(registry.setRoomBlob(room.key, PVZ2, 'x'.repeat(ROOM_BLOB_MAX_BYTES + 1)), {code: 'ROOM_BLOB_TOO_LARGE'});
  await assert.rejects(registry.setRoomBlob(room.key, PVZ2, {payload: 'y'.repeat(ROOM_BLOB_MAX_BYTES)}), {code: 'ROOM_BLOB_TOO_LARGE'});
  for (const bad of [null, 42, true, [1, 2]])
    await assert.rejects(registry.setRoomBlob(room.key, PVZ2, bad), {code: 'ROOM_BLOB_INVALID'});
  await assert.rejects(registry.setRoomBlob('missing-room', PVZ2, {a: 1}), {code: 'ROOM_NOT_FOUND'});
  await assert.rejects(registry.setRoomBlob(room.key, 'Bad Id', {a: 1}), {code: 'GAME_ID_INVALID'});
  assert.equal(registry.getRoomBlob(room.key, PVZ2), null);
  assert.equal(registry.getRoomBlob('missing-room', PVZ2), null);
  assert.equal(registry.getRoomBlob(room.key, 'Bad Id'), null);
  // Exactly at the byte limit is accepted.
  const atLimit = 'z'.repeat(ROOM_BLOB_MAX_BYTES);
  const saved = await registry.setRoomBlob(room.key, PVZ2, atLimit);
  assert.equal(saved.rev, 1);
  assert.equal(registry.getRoomBlob(room.key, PVZ2).data.length, ROOM_BLOB_MAX_BYTES);
});

test('expired room removal deletes its save blobs too', async t => {
  const {registry} = await fixture(t);
  const room = await registry.create({name: '过期房间', gameId: PVZ2});
  await registry.setRoomBlob(room.key, PVZ2, {[SECRET]: 1});
  assert.equal(registry.getRoomBlob(room.key, PVZ2).rev, 1);
  const gameIds = new Set([PVZ2]);
  const first = registry.reconcileVacancies({key: room.key, gameIds, isOccupied: () => false, now: 1_000, ttlMs: 0});
  assert.deepEqual(first.expired, []);
  assert.ok(registry.data.rooms[room.key].vacantSince === 1_000);
  const second = registry.reconcileVacancies({key: room.key, gameIds, isOccupied: () => false, now: 2_000, ttlMs: 0});
  assert.deepEqual(second.expired, [room.key]);
  assert.equal(registry.record(room.key), null);
  assert.equal(registry.getRoomBlob(room.key, PVZ2), null);
  assert.equal(registry.data.blobs?.[room.key], undefined);
  await registry.persist();
  const fresh = await new RoomRegistry({file: registry.file}).load();
  assert.equal(fresh.getRoomBlob(room.key, PVZ2), null);
  assert.equal(JSON.stringify(fresh.list()).includes(SECRET), false);
});

test('public /api/rooms and /api/games never expose the room save blob', async t => {
  const {registry} = await fixture(t);
  const room = await registry.create({name: '公开展示房间', gameId: PVZ2});
  await registry.setSave(room.key, PVZ2, {levelId: 0});
  await registry.setRoomBlob(room.key, PVZ2, {levelId: 'egypt1', [SECRET]: 'do-not-leak'});
  const app = await startRoomLobby({port: 0, catalog: [pvz2Game], registry});
  t.after(() => app.close());
  const roomsResponse = await fetch(app.url + '/api/rooms');
  assert.equal(roomsResponse.status, 200);
  const roomsText = await roomsResponse.text();
  assert.equal(roomsText.includes(SECRET), false, '/api/rooms must not expose the blob');
  const roomsBody = JSON.parse(roomsText);
  assert.ok(roomsBody.rooms.some(item => item.key === room.key && item.gameId === PVZ2));
  assert.deepEqual(roomsBody.rooms.find(item => item.key === room.key).saves, {[PVZ2]: {levelId: 0, updatedAt: roomsBody.rooms.find(item => item.key === room.key).saves[PVZ2].updatedAt}});
  const gamesText = await fetch(app.url + '/api/games').then(response => response.text());
  assert.equal(gamesText.includes(SECRET), false, '/api/games must not expose the blob');
  // A fresh registry from the same file can still load the blob for the relay.
  const reloaded = await new RoomRegistry({file: registry.file}).load();
  assert.deepEqual(reloaded.getRoomBlob(room.key, PVZ2).data, {levelId: 'egypt1', [SECRET]: 'do-not-leak'});
});

function wsClient(t, app, token, {url = app.lobbyWsUrl, origin} = {}) {
  const ws = new WebSocket(url + '?' + new URLSearchParams({token}), origin ? {origin} : {});
  const messages = [];
  ws.on('message', buffer => messages.push(JSON.parse(buffer.toString())));
  t.after(() => ws.terminate());
  return {ws, messages,
    async waitFor(predicate, timeout = 5000) {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        const found = messages.find(predicate);
        if (found) return found;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      throw Error('Timed out waiting for message: ' + JSON.stringify(messages.slice(-4)));
    }};
}

const postJson = async (url, body) => {
  const response = await fetch(url, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});
  return {status: response.status, body: await response.json()};
};

test('pvz2 lobby session wires host saves through the relay into the registry (and a reconnecting seat gets the saved blob)', async t => {
  const {registry} = await fixture(t);
  const app = await startRoomLobby({port: 0, catalog: [pvz2Game], registry});
  t.after(() => app.close());
  const name = 'PvZ2联机存档房间';
  const password = 'pass1234';
  const created = await postJson(app.url + '/api/rooms', {name, password});
  assert.equal(created.status, 201);
  assert.equal(created.body.seat, 0);
  const joined = await postJson(app.url + '/api/rooms/join', {name, password});
  assert.equal(joined.status, 200);
  assert.equal(joined.body.seat, 1);
  const roomKey = created.body.room.key;

  const lobbyA = wsClient(t, app, created.body.token);
  const lobbyB = wsClient(t, app, joined.body.token);
  await lobbyA.waitFor(message => message.type === 'state' && message.room.bothConnected);
  lobbyA.ws.send(JSON.stringify({type: 'select-game', gameId: PVZ2}));
  lobbyA.ws.send(JSON.stringify({type: 'propose-level', gameId: PVZ2, levelId: 0}));
  const banner = await lobbyB.waitFor(message => message.type === 'state' && message.room.proposal);
  lobbyB.ws.send(JSON.stringify({type: 'confirm-level', proposalId: banner.room.proposal.id}));
  const startedA = await lobbyA.waitFor(message => message.type === 'session-start');
  const startedB = await lobbyB.waitFor(message => message.type === 'session-start');
  assert.equal(startedA.session.gameId, PVZ2);
  assert.equal(startedA.session.tokenInFragment, true);
  assert.match(startedA.session.wsUrl, /\/pvz2-gardendless$/);
  assert.match(startedA.session.token, /^[a-f0-9]{48}$/);
  assert.notEqual(startedA.session.token, startedB.session.token);

  const matchUrl = app.lobbyWsUrl.replace('/lobby', '/pvz2-gardendless');
  const origin = 'http://127.0.0.1:8787';
  const hostMatch = wsClient(t, app, startedA.session.token, {url: matchUrl, origin});
  const guestMatch = wsClient(t, app, startedB.session.token, {url: matchUrl, origin});
  await hostMatch.waitFor(message => message.type === 'peer-joined' && message.seat === 1);
  await guestMatch.waitFor(message => message.type === 'peer-joined' && message.seat === 0);

  // Host save goes through room-lobby -> createPvz2Match({loadSave,onSave}) -> registry.
  const saveData = {levelId: 'egypt1', sun: 500, plants: [{id: 1, l: 2, c: 2}], [SECRET]: 'lobby-save'};
  hostMatch.ws.send(JSON.stringify({t: 'save', data: saveData, rev: 0}));
  const hostAck = await hostMatch.waitFor(message => message.type === 'room-save' && message.rev === 1);
  const guestApply = await guestMatch.waitFor(message => message.type === 'room-save' && message.rev === 1);
  assert.deepEqual(hostAck.data, saveData);
  assert.deepEqual(guestApply.data, saveData);
  assert.equal(guestMatch.messages.some(message => message.t === 'save'), false, 'raw save frame is not relayed');
  const stored = registry.getRoomBlob(roomKey, PVZ2);
  assert.equal(stored.rev, 1);
  assert.deepEqual(stored.data, saveData);
  // Public lobby APIs still never expose the blob.
  const roomsText = await fetch(app.url + '/api/rooms').then(response => response.text());
  assert.equal(roomsText.includes(SECRET), false);
  assert.equal((await fetch(app.url + '/api/games').then(response => response.text())).includes(SECRET), false);
  // Registry file was persisted atomically (a fresh registry loads the blob).
  const reloaded = await new RoomRegistry({file: registry.file}).load();
  assert.deepEqual(reloaded.getRoomBlob(roomKey, PVZ2).data, saveData);

  // A seat reconnecting to the same match receives the saved blob on attach.
  guestMatch.ws.close();
  await hostMatch.waitFor(message => message.type === 'peer-left' && message.seat === 1);
  const guestAgain = wsClient(t, app, startedB.session.token, {url: matchUrl, origin});
  const resent = await guestAgain.waitFor(message => message.type === 'room-save');
  assert.equal(resent.rev, 1);
  assert.deepEqual(resent.data, saveData);
  assert.ok(await guestAgain.waitFor(message => message.type === 'peer-joined' && message.seat === 0));
  // A second save from the host bumps rev to 2 and reaches both seats.
  hostMatch.ws.send(JSON.stringify({t: 'save', data: {levelId: 'pirate1'}, rev: 1}));
  const ack2 = await hostMatch.waitFor(message => message.type === 'room-save' && message.rev === 2);
  assert.deepEqual(ack2.data, {levelId: 'pirate1'});
  const apply2 = await guestAgain.waitFor(message => message.type === 'room-save' && message.rev === 2);
  assert.deepEqual(apply2.data, {levelId: 'pirate1'});
  assert.equal(registry.getRoomBlob(roomKey, PVZ2).rev, 2);
});
