#!/usr/bin/env node
// Dev check (round 4): room saves are isolated per room. Room A gets a host save
// (custom marker, rev 2); a fresh Room B starts its own free save (rev 1,
// data.room = room B, no marker from A). The public /api/rooms never exposes
// either blob. Uses its own lobby ports and provisions nothing.
// Usage: node local/pvz2-gardendless/dev/room-save-isolation.mjs [--port 19663] [--headed]
import path from 'node:path';
import os from 'node:os';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {startGameLobby} from '../../../scripts/start-game-lobby.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..', '..');
const argv = process.argv.slice(2);
const flag = name => argv.includes(name);
const opt = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback; };
const port = Number(opt('--port', '19663'));
const headed = flag('--headed');
const privateRoot = path.join(REPO, 'local', 'private-games');
const temporary = await mkdtemp(path.join(os.tmpdir(), 'pvz2-room-save-isolation-'));
const evidenceDir = path.join(HERE);
const MARKER = 'ROOM-A-ISOLATION-MARKER';
const template = 'http://127.0.0.1:' + port + '/';
let app;
const browser = await chromium.launch({channel: 'msedge', headless: !headed,
  args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--no-proxy-server']});
const pages = [];
const errors = [];
const result = {startedAt: new Date().toISOString(), checks: {}};

const click = async (page, sel) => { await page.locator(sel).first().evaluate(el => el.click()); };
async function dismiss(page) {
  const save = page.locator('[data-action="save-profile"]');
  if (await save.count() && await save.first().isVisible().catch(() => false)) {
    await save.first().evaluate(el => el.click());
    await sleep(300);
  }
}
async function waitNode(check, timeout, label, interval = 300) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try { const value = await check(); if (value) return value; } catch {}
    await sleep(interval);
  }
  throw Error(label + ' timed out after ' + timeout + 'ms');
}
async function newPlayer(name) {
  const context = await browser.newContext({viewport: {width: 1280, height: 800}});
  const page = await context.newPage();
  await page.addInitScript(profile => {
    try { localStorage.setItem('fb-guest-profile', JSON.stringify(profile)); } catch (e) {}
  }, {name, avatar: '🐟', bg: '#2ecc71'});
  page.on('pageerror', e => errors.push(name + ': ' + String(e).slice(0, 200)));
  page.setDefaultTimeout(30000);
  pages.push(page);
  return page;
}
async function enterRoom(host, guest, roomName, password) {
  await host.goto(template, {waitUntil: 'domcontentloaded'});
  await host.locator('[data-action="focus-create"][data-game="pvz2-gardendless"]').first().waitFor({timeout: 20000});
  await dismiss(host);
  await click(host, '[data-action="focus-create"][data-game="pvz2-gardendless"]');
  await host.locator('#create-name').fill(roomName);
  await host.locator('#create-password').fill(password);
  await click(host, '[data-action="create-room"]');
  await host.locator('[data-action="level"][data-game="pvz2-gardendless"]').first().waitFor({timeout: 20000});
  // Invitation link (the same URL the host gets after creating the room) shows the join form.
  await guest.goto(template + '?room=' + encodeURIComponent(roomName), {waitUntil: 'domcontentloaded'});
  await dismiss(guest);
  await guest.locator('#join-password').waitFor({timeout: 15000});
  await guest.locator('#join-password').fill(password);
  await click(guest, '[data-action="confirm-join"]');
  await guest.locator('[data-action="level"][data-game="pvz2-gardendless"]').first().waitFor({timeout: 15000});
  await host.waitForFunction(() => {
    const b = document.querySelector('[data-action="level"][data-game="pvz2-gardendless"][data-level="0"]');
    return b && !b.disabled;
  }, null, {timeout: 15000});
  let confirmVisible = false;
  for (let attempt = 0; attempt < 5 && !confirmVisible; attempt++) {
    await click(host, '[data-action="level"][data-game="pvz2-gardendless"][data-level="0"]');
    await sleep(1000);
    confirmVisible = await guest.locator('[data-action="confirm-level"]').first().isVisible().catch(() => false);
  }
  assert.ok(confirmVisible, 'guest did not see confirm dialog');
  await click(guest, '[data-action="confirm-level"]');
  await Promise.all([
    host.waitForURL(u => u.pathname === '/pvz2-gardendless/index.html' && u.searchParams.get('seat') === '0', {timeout: 30000}),
    guest.waitForURL(u => u.pathname === '/pvz2-gardendless/index.html' && u.searchParams.get('seat') === '1', {timeout: 30000}),
  ]);
  await Promise.all([
    host.waitForFunction(() => window.__coop?.ready === true && window.__coop.state?.().phase === 'menu', null, {timeout: 180000}),
    guest.waitForFunction(() => window.__coop?.ready === true && window.__coop.state?.().phase === 'menu', null, {timeout: 180000}),
  ]);
}
async function readBlob(roomKey) {
  try {
    const parsed = JSON.parse(await readFile(path.join(temporary, 'rooms.json'), 'utf8'));
    return parsed?.blobs?.[roomKey]?.['pvz2-gardendless'] ?? null;
  } catch { return null; }
}
try {
  app = await startGameLobby({root: privateRoot, shanyiRoot: privateRoot, manifestsDir: path.join(REPO, 'config', 'games'),
    roomsFile: path.join(temporary, 'rooms.json'), viewerPort: port, lobbyPort: port + 1});
  result.lobbyUrl = app.url;

  // ---- Room A ----
  const roomA = 'ISOA-' + Date.now().toString(36);
  const hostA = await newPlayer('存档主机');
  const guestA = await newPlayer('存档客机');
  await enterRoom(hostA, guestA, roomA, 'isolation-qa');
  const keyA = roomA.toLowerCase();
  const blobA1 = await waitNode(async () => {
    const b = await readBlob(keyA);
    return b && b.rev >= 1 ? b : null;
  }, 25000, 'room A initial room-save');
  // Host sends a distinctive save through the relay -> rev grows to 2 and the blob carries the marker.
  await hostA.evaluate((marker) => {
    window.__coop.send({t: 'save', data: {v: 1, room: 'ROOM-A', game: 'pvz2-gardendless', free: true, marker}, rev: 1});
  }, MARKER);
  const blobA2 = await waitNode(async () => {
    const b = await readBlob(keyA);
    return b && b.rev >= 2 && JSON.stringify(b.data).includes(MARKER) ? b : null;
  }, 15000, 'room A save marker persisted (rev 2)');
  result.checks.roomA = {key: keyA, rev: blobA2.rev, initialRev: blobA1.rev, hasMarker: true};
  console.log('room A save ok:', JSON.stringify(result.checks.roomA));

  // ---- Room B (completely different players/pages) ----
  const roomB = 'ISOB-' + Date.now().toString(36);
  const hostB = await newPlayer('新档主机');
  const guestB = await newPlayer('新档客机');
  await enterRoom(hostB, guestB, roomB, 'isolation-qa');
  const keyB = roomB.toLowerCase();
  const blobB = await waitNode(async () => {
    const b = await readBlob(keyB);
    return b && b.rev >= 1 ? b : null;
  }, 25000, 'room B initial room-save');
  assert.equal(blobB.rev, 1, 'room B should start at rev 1: ' + JSON.stringify({rev: blobB.rev}));
  assert.equal(blobB.data?.room, roomB, 'room B blob should carry room B id: ' + JSON.stringify(blobB.data?.room));
  assert.equal(JSON.stringify(blobB.data).includes(MARKER), false, 'room B must not inherit room A save marker');
  assert.notEqual(blobB.rev, blobA2.rev, 'room B rev is independent');
  result.checks.roomB = {key: keyB, rev: blobB.rev, room: blobB.data?.room, hasMarker: JSON.stringify(blobB.data).includes(MARKER)};
  console.log('room B save ok:', JSON.stringify(result.checks.roomB));

  // Public lobby API never exposes either blob payload.
  const roomsText = await fetch(app.url + '/api/rooms').then(r => r.text());
  assert.equal(roomsText.includes(MARKER), false, '/api/rooms must not expose room saves');
  result.checks.api = {exposesMarker: false};
  assert.deepEqual(errors, [], 'page errors: ' + JSON.stringify(errors));
  result.ok = true;
  result.finishedAt = new Date().toISOString();
  console.log('PASS: room saves are isolated per room (A rev ' + blobA2.rev + ' marker; B rev 1 fresh), /api/rooms does not expose blobs');
} catch (error) {
  result.ok = false;
  result.error = String(error?.stack || error);
  console.error('FAIL:', error?.stack || error);
  process.exitCode = 1;
} finally {
  await writeFile(path.join(evidenceDir, 'room-save-isolation-result.json'), JSON.stringify(result, null, 2) + '\n').catch(() => {});
  await browser.close().catch(() => {});
  await app?.close().catch(() => {});
  if (!process.exitCode) await rm(temporary, {recursive: true, force: true}).catch(() => {});
}
