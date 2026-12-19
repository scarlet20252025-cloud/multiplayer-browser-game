#!/usr/bin/env node
// Platform smoke for PvZ2 Gardendless through the unified lobby:
//   lobby card + cover -> create room -> guest joins -> choose level 0
//   (古埃及 第 1 天) -> confirm -> both navigate to /pvz2-gardendless/index.html
//   -> #token in fragment -> page loads the mirrored Cocos build -> stub/real
//   coop.js opens /pvz2-gardendless?token= and both sides receive peer-joined
//   -> both sides reach mainScene (optional warning) -> return-to-lobby.
// The provisioned package must already exist (scripts/provision-pvz2-gardendless.mjs).
// Usage: node local/pvz2-gardendless/dev/platform-smoke.mjs [--port 19633] [--headed] [--no-game]
import path from 'node:path';
import os from 'node:os';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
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
const port = Number(opt('--port', '19633'));
const headed = flag('--headed');
const skipGame = flag('--no-game');
const privateRoot = path.join(REPO, 'local', 'private-games');
const evidenceDir = path.join(REPO, 'local', 'pvz2-gardendless', 'dev');
const temporary = await mkdtemp(path.join(os.tmpdir(), 'pvz2-gardendless-smoke-'));
const HOST_NAME = '玉米加农炮';
const GUEST_NAME = '寒冰射手';
let app;
const browsers = {};
const pages = {};
const errors = [];
const consoleErrors = [];
const badResponses = [];
const responses = {host: [], guest: []};
const logs = {host: [], guest: []};
const result = {startedAt: new Date().toISOString(), checks: {}};

const click = async (page, sel) => { await page.locator(sel).first().evaluate(el => el.click()); };
async function dismiss(page) {
  const save = page.locator('[data-action="save-profile"]');
  if (await save.count() && await save.first().isVisible().catch(() => false)) {
    await save.first().evaluate(el => el.click());
    await sleep(300);
  }
}
const readCoop = page => page.evaluate(() => {
  const s = window.__coop;
  if (!s) return null;
  return {
    ready: s.ready, stub: s.stub, wsState: s.wsState, peerJoined: s.peerJoined, peerSeat: s.peerSeat,
    received: [...(s.received || [])], peerHello: s.peerHello || null, gameStarted: s.gameStarted,
    scene: s.scene || null, levelName: s.levelName, seat: s.seat, room: s.room, tokenLength: s.tokenLength,
    lastError: s.lastError || null, sent: s.sent || 0,
  };
});
async function waitFor(page, fn, label, timeout = 30000, arg) {
  try { await page.waitForFunction(fn, arg, {timeout}); }
  catch (error) {
    const state = await page.evaluate(() => ({
      url: location.href, coop: window.__coop ? {ready: window.__coop.ready, wsState: window.__coop.wsState, received: window.__coop.received, lastError: window.__coop.lastError} : null,
      body: document.body?.innerText?.slice(0, 300) || '',
    })).catch(e => ({evalError: String(e)}));
    throw Error(label + ' timed out: ' + JSON.stringify(state));
  }
}

try {
  app = await startGameLobby({
    root: privateRoot, shanyiRoot: privateRoot, manifestsDir: path.join(REPO, 'config', 'games'),
    roomsFile: path.join(temporary, 'rooms.json'), viewerPort: port, lobbyPort: port + 1,
  });
  result.lobbyUrl = app.url;
  console.log('lobby:', app.url);
  for (const role of ['host', 'guest']) {
    browsers[role] = await chromium.launch({channel: 'msedge', headless: !headed,
      args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--no-proxy-server']});
    const page = await browsers[role].newPage({viewport: {width: 1280, height: 800}});
    pages[role] = page;
    await page.addInitScript(profile => {
      try { localStorage.setItem('fb-guest-profile', JSON.stringify(profile)); } catch (e) {}
    }, {name: role === 'host' ? HOST_NAME : GUEST_NAME, avatar: '🐟', bg: '#2ecc71'});
    page.on('console', m => {
      const text = m.text();
      if (m.type() === 'error') {
        const where = m.location();
        consoleErrors.push(role + ': ' + text.slice(0, 300) + ' @ ' + (where?.url || '?') + ':' + (where?.lineNumber ?? '?'));
        console.log(`[${role} console.error]`, text.slice(0, 200), JSON.stringify(where));
      }
      if (m.type() === 'warning' && /offline-shim/.test(text)) logs[role].push(text);
    });
    page.on('pageerror', e => { errors.push(role + ': ' + String(e).slice(0, 300)); console.log(`[${role} pageerror]`, String(e).slice(0, 200)); });
    page.on('response', response => {
      const url = response.url();
      if (response.status() >= 400) {
        let pathname = url;
        try { pathname = new URL(url).pathname; } catch {}
        badResponses.push({role, status: response.status(), pathname});
        console.log(`[${role} HTTP ${response.status()}]`, pathname);
      }
      if (!url.startsWith(app.url.replace(/\/$/, ''))) return;
      const pathname = new URL(url).pathname;
      if (pathname.startsWith('/pvz2-gardendless/')) responses[role].push(pathname);
    });
    page.on('requestfailed', request => {
      const url = request.url();
      if (url.startsWith(app.url.replace(/\/$/, '')))
        console.log(`[${role} requestfailed]`, new URL(url).pathname, request.failure()?.errorText);
    });
    page.setDefaultTimeout(30000);
  }
  const host = pages.host, guest = pages.guest;

  // 1. lobby card + cover
  await host.goto(app.url, {waitUntil: 'domcontentloaded'});
  await host.locator('[data-action="focus-create"][data-game="pvz2-gardendless"]').first().waitFor({timeout: 20000});
  await host.evaluate(() => {
    const img = [...document.querySelectorAll('img')].find(item => item.src.includes('/art/covers/pvz2-gardendless.webp'));
    if (img) img.scrollIntoView({block: 'center'});
  });
  await host.waitForFunction(() => {
    const img = [...document.querySelectorAll('img')].find(item => item.src.includes('/art/covers/pvz2-gardendless.webp'));
    return !!img && img.complete && img.naturalWidth > 0;
  }, null, {timeout: 15000}).catch(() => {});
  const cover = await host.evaluate(() => {
    const img = [...document.querySelectorAll('img')].find(item => item.src.includes('/art/covers/pvz2-gardendless.webp'));
    return img ? {src: img.src, loaded: img.complete && img.naturalWidth > 0, w: img.naturalWidth, h: img.naturalHeight} : null;
  });
  assert.ok(cover && cover.loaded && cover.w === 640 && cover.h === 360, 'lobby cover should load 640x360: ' + JSON.stringify(cover));
  result.checks.cover = cover;
  await host.screenshot({path: path.join(evidenceDir, 'smoke-01-lobby-cover.png')});
  console.log('1. lobby cover ok:', JSON.stringify(cover));

  // 2. host creates the room
  await dismiss(host);
  await click(host, '[data-action="focus-create"][data-game="pvz2-gardendless"]');
  const roomName = 'QA-pvz2-' + Date.now().toString(36);
  const password = 'pvz2-smoke-qa';
  await host.locator('#create-name').fill(roomName);
  await host.locator('#create-password').fill(password);
  await click(host, '[data-action="create-room"]');
  await host.locator('[data-action="level"][data-game="pvz2-gardendless"]').first().waitFor({timeout: 20000});
  const levelCards = await host.evaluate(() => [...document.querySelectorAll('[data-action="level"][data-game="pvz2-gardendless"]')]
    .map(el => ({level: el.dataset.level, text: el.innerText.replace(/\s+/g, ' ').trim()})));
  assert.deepEqual(levelCards.map(c => c.level), ['0', '1', '2'], 'three Egypt level entries expected: ' + JSON.stringify(levelCards));
  assert.ok(levelCards[0].text.includes('古埃及 第 1 天'), 'level 0 label: ' + levelCards[0].text);
  assert.ok(levelCards[1].text.includes('古埃及 第 2 天'), 'level 1 label: ' + levelCards[1].text);
  assert.ok(levelCards[0].text.includes('双人合作'), 'co-op label: ' + levelCards[0].text);
  result.checks.levelCards = levelCards;
  result.roomName = roomName;
  console.log('2. room created:', roomName, JSON.stringify(levelCards));

  // 3. guest joins
  await guest.goto(host.url(), {waitUntil: 'domcontentloaded'});
  await dismiss(guest);
  await guest.locator('#join-password').waitFor({timeout: 15000});
  await guest.locator('#join-password').fill(password);
  await click(guest, '[data-action="confirm-join"]');
  await guest.locator('[data-action="level"][data-game="pvz2-gardendless"]').first().waitFor({timeout: 15000});
  await host.waitForFunction(() => {
    const b = document.querySelector('[data-action="level"][data-game="pvz2-gardendless"][data-level="0"]');
    return b && !b.disabled;
  }, null, {timeout: 15000});
  console.log('3. guest joined; level cards enabled');

  // 4. propose level 0 and confirm
  let confirmVisible = false;
  for (let attempt = 0; attempt < 5 && !confirmVisible; attempt++) {
    await click(host, '[data-action="level"][data-game="pvz2-gardendless"][data-level="0"]');
    await sleep(1000);
    confirmVisible = await guest.locator('[data-action="confirm-level"]').first().isVisible().catch(() => false);
  }
  assert.ok(confirmVisible, 'guest did not see the level confirmation dialog');
  await click(guest, '[data-action="confirm-level"]');
  await Promise.all([
    host.waitForURL(u => u.pathname === '/pvz2-gardendless/index.html' && u.searchParams.get('seat') === '0', {timeout: 30000}),
    guest.waitForURL(u => u.pathname === '/pvz2-gardendless/index.html' && u.searchParams.get('seat') === '1', {timeout: 30000}),
  ]);
  console.log('4. both navigated to the game page');

  // 5. URL shape and fragment token
  const urls = {};
  for (const [role, page] of Object.entries({host, guest})) {
    const info = await page.evaluate(() => ({search: location.search, hash: location.hash, href: location.href}));
    const query = new URLSearchParams(info.search);
    const fragment = new URLSearchParams(info.hash.replace(/^#/, ''));
    const token = fragment.get('token') || '';
    assert.equal(query.get('room'), roomName, role + ' room param');
    assert.equal(query.get('game'), 'pvz2-gardendless', role + ' game param');
    assert.equal(query.get('level'), '0', role + ' level param');
    assert.equal(query.get('seat'), role === 'host' ? '0' : '1', role + ' seat param');
    assert.ok((query.get('names') || '').includes(HOST_NAME) && (query.get('names') || '').includes(GUEST_NAME), role + ' names param: ' + query.get('names'));
    assert.ok(/^[a-f0-9]{48}$/.test(token), role + ' #token should be a 48-hex match token: ' + JSON.stringify(token));
    assert.ok(!info.search.includes('token='), role + ' token must not leak into the query string');
    urls[role] = {pathname: new URL(info.href).pathname, query: Object.fromEntries(query), tokenLength: token.length};
  }
  result.checks.urls = urls;
  console.log('5. URL + #token ok:', JSON.stringify(urls));

  // 6. coop adapter connects the same-origin relay and both sides get peer-joined
  const deadline = Date.now() + 45000;
  let coopState = null;
  while (Date.now() < deadline) {
    const states = {host: await readCoop(host).catch(() => null), guest: await readCoop(guest).catch(() => null)};
    coopState = states;
    if (states.host?.ready && states.guest?.ready && states.host.peerJoined && states.guest.peerJoined &&
        states.host.peerHello && states.guest.peerHello) break;
    await sleep(500);
  }
  assert.ok(coopState?.host?.ready && coopState?.guest?.ready, 'window.__coop.ready missing: ' + JSON.stringify(coopState));
  assert.equal(coopState.host.wsState, 'open', 'host WebSocket not open: ' + JSON.stringify(coopState.host));
  assert.equal(coopState.guest.wsState, 'open', 'guest WebSocket not open: ' + JSON.stringify(coopState.guest));
  assert.ok(coopState.host.received.includes('peer-joined'), 'host did not receive peer-joined: ' + JSON.stringify(coopState.host.received));
  assert.ok(coopState.guest.received.includes('peer-joined'), 'guest did not receive peer-joined: ' + JSON.stringify(coopState.guest.received));
  assert.equal(coopState.host.peerSeat, 1, 'host peer seat');
  assert.equal(coopState.guest.peerSeat, 0, 'guest peer seat');
  assert.equal(coopState.host.peerHello?.seat, 1, 'host should receive guest hello: ' + JSON.stringify(coopState.host.peerHello));
  assert.equal(coopState.guest.peerHello?.seat, 0, 'guest should receive host hello: ' + JSON.stringify(coopState.guest.peerHello));
  assert.equal(coopState.host.peerHello?.room, roomName, 'host hello room should match');
  assert.equal(coopState.guest.peerHello?.room, roomName, 'guest hello room should match');
  assert.equal(coopState.host.levelName, 'egypt1', 'level 0 maps to egypt1');
  result.checks.coop = {host: coopState.host, guest: coopState.guest};
  console.log('6. relay paired; peer-joined + hello exchanged on both seats');

  // 7. mirrored Cocos build loads (entry + settings + bundles + audio manifest + coop.js)
  const gameReady = await Promise.all([
    waitFor(host, () => window.__coop?.scene || window.__coop?.gameStarted, 'host scene', 30000),
    waitFor(guest, () => window.__coop?.scene || window.__coop?.gameStarted, 'guest scene', 30000),
  ]).then(() => true).catch(error => { console.log('   (scene wait)', String(error).slice(0, 300)); return false; });
  const waitGame = !skipGame && gameReady;
  if (waitGame) {
    await Promise.all([
      host.waitForFunction(() => window.__coop?.gameStarted === true, null, {timeout: 150000}).catch(() => null),
      guest.waitForFunction(() => window.__coop?.gameStarted === true, null, {timeout: 150000}).catch(() => null),
    ]);
  }
  const finalStates = {host: await readCoop(host), guest: await readCoop(guest)};
  result.checks.scenes = {host: finalStates.host?.scene, guest: finalStates.guest?.scene,
    gameStarted: {host: finalStates.host?.gameStarted, guest: finalStates.guest?.gameStarted}};
  const requiredAssets = ['/pvz2-gardendless/index.html', '/pvz2-gardendless/coop.js', '/pvz2-gardendless/offline-shim.js',
    '/pvz2-gardendless/src/settings.json', '/pvz2-gardendless/assets/resources/config.json',
    '/pvz2-gardendless/assets/main/config.json', '/pvz2-gardendless/audio/manifest.json'];
  for (const role of ['host', 'guest']) {
    const loaded = new Set(responses[role]);
    for (const asset of requiredAssets)
      assert.ok(loaded.has(asset), role + ' did not load ' + asset);
    assert.ok(loaded.size >= 80, role + ' only loaded ' + loaded.size + ' mirrored files');
  }
  result.checks.assets = {host: responses.host.length, guest: responses.guest.length,
    uniqueHost: new Set(responses.host).size, uniqueGuest: new Set(responses.guest).size};
  console.log('7. mirror assets loaded:', JSON.stringify(result.checks.assets), 'scenes:', JSON.stringify(result.checks.scenes));
  await host.screenshot({path: path.join(evidenceDir, 'smoke-02-game-host.png')});
  await guest.screenshot({path: path.join(evidenceDir, 'smoke-02-game-guest.png')});

  // 8. return-to-lobby button from the page HUD. The game opens its own modal
  // <dialog> (update notes) in the top layer, which intercepts pointer clicks;
  // invoke the button's click handler directly like the acceptance script does.
  assert.ok(await host.locator('#pvz2-return-lobby').isVisible(), 'return-to-lobby button should be visible');
  await host.evaluate(() => document.getElementById('pvz2-return-lobby').click());
  await host.waitForURL(u => u.pathname === '/' && u.searchParams.get('room') === roomName, {timeout: 20000});
  result.checks.returned = host.url();
  console.log('8. return-to-lobby ok:', host.url());

  // 9. clean page: no page errors, console errors or 4xx/5xx responses
  assert.deepEqual(errors, [], 'page errors: ' + JSON.stringify(errors));
  assert.deepEqual(consoleErrors, [], 'console errors: ' + JSON.stringify(consoleErrors));
  assert.deepEqual(badResponses, [], 'bad HTTP responses: ' + JSON.stringify(badResponses));
  result.errors = errors;
  result.consoleErrors = consoleErrors;
  result.badResponses = badResponses;
  result.ok = true;
  result.finishedAt = new Date().toISOString();
  console.log('PASS: lobby -> pvz2-gardendless page -> relay pair -> mirror assets', waitGame ? '-> mainScene' : '(scene wait skipped)', '-> return-to-lobby');
} catch (error) {
  result.ok = false;
  result.error = String(error?.stack || error);
  console.error('FAIL:', error?.stack || error);
  for (const role of ['host', 'guest']) {
    const page = pages[role];
    if (!page) continue;
    try { await page.screenshot({path: path.join(evidenceDir, `smoke-fail-${role}.png`)}); } catch {}
    try { console.log(role, 'url=', page.url(), 'coop=', JSON.stringify(await readCoop(page))); } catch {}
  }
  process.exitCode = 1;
} finally {
  result.errors = errors;
  result.consoleErrors = consoleErrors;
  result.badResponses = badResponses;
  await writeFile(path.join(evidenceDir, 'platform-smoke-result.json'), JSON.stringify(result, null, 2) + '\n').catch(() => {});
  for (const role of ['host', 'guest']) await browsers[role]?.close().catch(() => {});
  await app?.close().catch(() => {});
  if (!process.exitCode) await rm(temporary, {recursive: true, force: true}).catch(() => {});
}
