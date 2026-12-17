#!/usr/bin/env node
// Acceptance for pvz-coop through the unified lobby (WASM PvZ-Portable + pvz95-coop netcode).
// Usage:
//   node scripts/verify-pvz-coop-room.mjs                 # start a local lobby
//   node scripts/verify-pvz-coop-room.mjs --origin http://39.108.93.52:10011/   # test a deployed origin
// Options: --port 19623 (local viewer port; lobby = port+1), --headed
import path from 'node:path';
import os from 'node:os';
import {mkdtemp, rm, mkdir, writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
import {startGameLobby} from './start-game-lobby.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const flag = name => argv.includes(name);
const opt = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback; };
const port = Number(opt('--port', '19623'));
const headed = flag('--headed');
const externalOrigin = opt('--origin', null);
const privateRoot = path.join(REPO, 'local', 'private-games');
const evidenceDir = path.join(REPO, 'local', 'pvz-research');
const temporary = await mkdtemp(path.join(os.tmpdir(), 'pvz-coop-room-'));
let app;
const browsers = {};
const pages = {};
const logs = {host: [], guest: []};
const errors = [];
const HOST_NAME = '向日葵队长';
const GUEST_NAME = '豌豆射手';
const expectedGameName = role => {
  try {
    const u = new URL(pages[role].url());
    const names = (u.searchParams.get('names') || '').split('|');
    const seat = Number(u.searchParams.get('seat') || '0');
    return [...(names[seat] || '')].slice(0, 12).join('');
  } catch { return ''; }
};
async function cursorInfo(role, playerId) {
  return await pages[role].evaluate(pid => {
    try {
      const read = sel => Module.ccall('pvzDebugCursor', 'number', ['number', 'number'], [pid, sel]);
      return {has: read(0), visible: read(1), x: read(2), y: read(3), player: read(4)};
    } catch (e) { return {error: String(e)}; }
  }, playerId).catch(e => ({error: String(e)}));
}
async function waitCursor(role, playerId, timeout = 6000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const info = await cursorInfo(role, playerId);
    if (info && info.has === 1 && info.visible === 1) return info;
    await sleep(200);
  }
  return null;
}
async function readProfileName(role) {
  return await pages[role].evaluate(() => {
    try { return Module.ccall('pvzDebugProfileName', 'string', [], []); } catch (e) { return 'ERR:' + String(e); }
  }).catch(e => 'EVALERR:' + String(e));
}
async function coinCount(role) {
  return await pages[role].evaluate(() => { try { return Module.ccall('pvzDebugCoinCount', 'number', [], []); } catch (e) { return -99; } }).catch(() => -99);
}
async function coinInfo(role, index) {
  return await pages[role].evaluate(i => {
    try {
      const read = selector => Module.ccall('pvzDebugCoin', 'number', ['number', 'number'], [i, selector]);
      return {type: read(0), x: read(1), y: read(2), collecting: read(3), ground: read(4)};
    } catch (e) { return {error: String(e)}; }
  }, index).catch(e => ({error: String(e)}));
}
const click = async (page, sel) => { await page.locator(sel).first().evaluate(el => el.click()); };
async function dismiss(page) {
  const save = page.locator('[data-action="save-profile"]');
  if (await save.count() && await save.first().isVisible().catch(() => false)) {
    await save.first().evaluate(el => el.click());
    await sleep(300);
  }
}
async function waitStateMatch(idxs, timeout = 10000) {
  const end = Date.now() + timeout;
  let pair = null;
  while (Date.now() < end) {
    const [h, g] = [await readState('host'), await readState('guest')];
    pair = [h, g];
    if (idxs.every(i => h[i] === g[i])) return pair;
    await sleep(200);
  }
  return pair;
}
async function readUiState(page) {
  return await page.evaluate(() => {
    try { return Module.ccall('pvzNetUiState', 'number', [], []); } catch (e) { return -1; }
  }).catch(() => -2);
}
async function waitUiBit(page, bit, expected, timeout) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const state = await readUiState(page);
    if (state >= 0 && Boolean(state & bit) === expected) return state;
    await sleep(250);
  }
  return null;
}
async function readState(role) {
  return await pages[role].evaluate(() => {
    try {
      const out = [];
      for (let i = 0; i < 16; i++) out.push(Module.ccall('pvzDebugGameState', 'number', ['number'], [i]));
      return out;
    } catch (e) { return ['ERR', String(e)]; }
  }).catch(e => ['EVALERR', String(e)]);
}
async function canvasClick(role, fx, fy) {
  const box = await pages[role].locator('canvas').boundingBox();
  if (!box) throw Error('canvas not visible for ' + role);
  await pages[role].mouse.click(box.x + box.width * fx, box.y + box.height * fy);
}
async function waitLog(role, needle, timeout = 30000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (logs[role].some(line => line.includes(needle))) return true;
    await sleep(250);
  }
  return false;
}
async function waitLogCount(role, needle, minCount, timeout = 30000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (logs[role].filter(line => line.includes(needle)).length >= minCount) return true;
    await sleep(250);
  }
  return false;
}

try {
  let targetUrl;
  if (externalOrigin) {
    targetUrl = externalOrigin.endsWith('/') ? externalOrigin : externalOrigin + '/';
  } else {
    app = await startGameLobby({
      root: privateRoot, shanyiRoot: privateRoot, manifestsDir: path.join(REPO, 'config', 'games'),
      roomsFile: path.join(temporary, 'rooms.json'), viewerPort: port, lobbyPort: port + 1,
    });
    targetUrl = app.url;
  }
  console.log('lobby:', targetUrl);
  for (const role of ['host', 'guest']) {
    browsers[role] = await chromium.launch({channel: 'msedge', headless: !headed,
      args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
        // System proxy (127.0.0.1:7897 on this host) intermittently 502s the
        // public LAN origin; verify the origin directly like curl does.
        '--no-proxy-server']});
    const page = await browsers[role].newPage({viewport: {width: 1100, height: 820}});
    pages[role] = page;
    await page.addInitScript(() => { Error.stackTraceLimit = 80; window.__pvzEvents = []; });
    // Give each browser a Chinese lobby profile up front (localStorage key used
    // by the unified lobby) so the room URL's names=... carries Chinese names.
    await page.addInitScript(profile => {
      try { localStorage.setItem('fb-guest-profile', JSON.stringify(profile)); } catch (e) {}
    }, {name: role === 'host' ? HOST_NAME : GUEST_NAME, avatar: '🐟', bg: '#2ecc71'});
    page.on('console', m => {
      const text = m.text();
      if (/pvznet/.test(text)) { logs[role].push(text); console.log(`[${role}]`, text.slice(0, 200)); }
      if (m.type() === 'error' && !/404/.test(text)) console.log(`[${role} console.error]`, text.slice(0, 200));
    });
    page.on('pageerror', e => { errors.push(role + ': ' + String(e).slice(0, 200)); console.log(`[${role} pageerror]`, String(e).slice(0, 200)); });
    page.on('dialog', dialog => { dialog.accept().catch(() => {}); });
    page.setDefaultTimeout(30000);
  }
  const host = pages.host, guest = pages.guest;

  // ---- unified lobby: create room, join, choose the single "原版冒险" level ----
  await host.goto(targetUrl, {waitUntil: 'domcontentloaded'});
  await host.locator('[data-action="focus-create"][data-game="pvz-coop"]').first().waitFor({timeout: 20000});
  await host.evaluate(() => {
    const img = [...document.querySelectorAll('img')].find(item => item.src.includes('/art/covers/pvz-coop.webp'));
    if (img) img.scrollIntoView({block: 'center'});
  });
  await host.waitForFunction(() => {
    const img = [...document.querySelectorAll('img')].find(item => item.src.includes('/art/covers/pvz-coop.webp'));
    return !!img && img.complete && img.naturalWidth > 0;
  }, null, {timeout: 10000}).catch(() => {});
  const cover = await host.evaluate(() => {
    const img = [...document.querySelectorAll('img')].find(item => item.src.includes('/art/covers/pvz-coop.webp'));
    return img ? {src: img.src, loaded: img.complete && img.naturalWidth > 0, w: img.naturalWidth, h: img.naturalHeight} : null;
  });
  assert.ok(cover && cover.loaded, 'lobby should display the pvz-coop cover image: ' + JSON.stringify(cover));
  await host.screenshot({path: path.join(evidenceDir, 'pvz1-lobby-cover.png')});
  console.log('1. lobby cover displayed:', JSON.stringify(cover));
  await dismiss(host);
  await click(host, '[data-action="focus-create"][data-game="pvz-coop"]');
  const roomName = 'QA-pvz1-' + Date.now().toString(36);
  const password = 'pvz1-coop-qa';
  await host.locator('#create-name').fill(roomName);
  await host.locator('#create-password').fill(password);
  await click(host, '[data-action="create-room"]');
  await host.locator('[data-action="level"][data-game="pvz-coop"]').first().waitFor({timeout: 20000});
  console.log('1. room created:', roomName);

  await guest.goto(host.url(), {waitUntil: 'domcontentloaded'});
  await dismiss(guest);
  await guest.locator('#join-password').waitFor({timeout: 15000});
  await guest.locator('#join-password').fill(password);
  await click(guest, '[data-action="confirm-join"]');
  await guest.locator('[data-action="level"][data-game="pvz-coop"]').first().waitFor({timeout: 15000});
  await host.waitForFunction(() => {
    const b = document.querySelector('[data-action="level"][data-game="pvz-coop"][data-level="0"]');
    return b && !b.disabled;
  }, null, {timeout: 15000});
  console.log('2. guest joined; level card enabled');

  await sleep(800);
  let confirmVisible = false;
  for (let attempt = 0; attempt < 5 && !confirmVisible; attempt++) {
    await click(host, '[data-action="level"][data-game="pvz-coop"][data-level="0"]');
    await sleep(1000);
    confirmVisible = await guest.locator('[data-action="confirm-level"]').first().isVisible().catch(() => false);
  }
  assert.ok(confirmVisible, 'guest did not see the level confirmation dialog after proposing');
  await click(guest, '[data-action="confirm-level"]');
  await Promise.all([
    host.waitForURL(u => u.pathname === '/pvz-coop/index.html' && u.searchParams.get('seat') === '0', {timeout: 30000}),
    guest.waitForURL(u => u.pathname === '/pvz-coop/index.html' && u.searchParams.get('seat') === '1', {timeout: 30000}),
  ]);
  console.log('3. both navigated to the WASM game page');

  // ---- auto-loaded GOTY assets start the game; click title to reach the menu ----
  await Promise.all([
    host.waitForFunction(() => document.body.classList.contains('game-mode'), null, {timeout: 180000}),
    guest.waitForFunction(() => document.body.classList.contains('game-mode'), null, {timeout: 180000}),
  ]);
  console.log('4. WASM game + server assets loaded on both clients');
  for (const role of ['host', 'guest']) {
    await sleep(4500);
    for (let attempt = 0; attempt < 10; attempt++) {
      await canvasClick(role, 0.5, 0.94);
      if (await waitLog(role, 'ws open', 2200)) break;
    }
    assert.ok(await waitLog(role, 'ws open', 3000), role + ' WebSocket did not open');
  }
  assert.ok(await waitLog('host', 'host accepted player id=1', 30000), 'host did not accept the guest handshake');
  assert.ok(await waitLog('guest', 'client connected player id=1', 30000), 'guest did not complete the handshake');
  console.log('5. relay handshake complete: host accepted player 1, guest connected as player 1');

  // ---- standard page shell, auto-joined room, no in-game LAN menu, CJK font ----
  await sleep(1200);
  for (const role of ['host', 'guest']) {
    const shell = await pages[role].evaluate(() => {
      const cards = [...document.querySelectorAll('#players .player')].map(el => el.innerText.replace(/\s+/g, ' ').trim());
      const panels = [...document.querySelectorAll('.game-grid > aside.panel')].map(el => el.innerText);
      const loading = document.getElementById('pvz-loading');
      const returnLink = document.getElementById('return-lobby-btn');
      const conn = document.getElementById('connection');
      let fontBytes = -1, zhWidth = -1, lanMenu = -1;
      try { fontBytes = Module.FS.readFile('/fonts/fzse_gbk.ttf').length; } catch (e) {}
      try { zhWidth = Module.ccall('pvzDebugTextWidth', 'number', ['string'], ['你好']); } catch (e) {}
      try { lanMenu = Module.ccall('pvzDebugLanMenuVisible', 'number', [], []); } catch (e) {}
      return {
        title: document.title,
        h1: document.querySelector('header h1')?.textContent?.trim(),
        headerText: document.querySelector('header')?.innerText?.replace(/\s+/g, ' ').trim(),
        roomText: document.getElementById('room-name')?.textContent?.trim(),
        cards, panels,
        stageCanvas: !!document.querySelector('.game-grid .stage canvas#canvas'),
        returnText: returnLink?.textContent?.trim(),
        loadingDisplay: loading ? getComputedStyle(loading).display : 'missing',
        connection: conn?.textContent?.trim(),
        hiddenBanner: document.getElementById('hidden-banner')?.hidden,
        fontBytes, zhWidth, lanMenu,
      };
    });
    assert.equal(shell.h1, '植物大战僵尸', role + ': header title');
    assert.ok(shell.roomText && shell.roomText.includes(roomName), role + ': header should show the room name: ' + JSON.stringify(shell.roomText));
    assert.equal(shell.cards.length, 2, role + ': player panel should list two players');
    assert.ok(shell.cards.some(c => c.includes(HOST_NAME)), role + ': host name missing from player panel: ' + JSON.stringify(shell.cards));
    assert.ok(shell.cards.some(c => c.includes(GUEST_NAME)), role + ': guest name missing from player panel: ' + JSON.stringify(shell.cards));
    assert.ok(shell.cards.some(c => c.includes('你')), role + ': player panel should mark the local seat');
    assert.equal(shell.panels.length, 2, role + ': should have two side panels');
    assert.ok(shell.panels[0].includes('房间玩家'), role + ': left panel title');
    assert.ok(shell.panels[1].includes('玩法') && shell.panels[1].includes('操作'), role + ': right panel should explain gameplay and controls');
    assert.ok(shell.stageCanvas, role + ': canvas should live inside the standard stage');
    assert.equal(shell.returnText, '返回房间', role + ': return button text');
    assert.equal(shell.loadingDisplay, 'none', role + ': loading overlay should be hidden after load');
    assert.equal(shell.lanMenu, 0, role + ': in-game LAN menu buttons must not be shown on the web build');
    assert.equal(shell.fontBytes, 2104924, role + ': CJK fallback font should be available in the WASM filesystem');
    assert.ok(shell.zhWidth > 0, role + ': fallback font should measure Chinese text (width=' + shell.zhWidth + ')');
    assert.equal(shell.hiddenBanner, true, role + ': background-tab banner should be hidden while visible');
    console.log('5b. standard page + auto-join + hidden LAN menu + CJK font on', role, JSON.stringify({cards: shell.cards, connection: shell.connection, zhWidth: shell.zhWidth}));
  }

  // ---- background-tab notice (emulated visibility change) ----
  const visCheck = await host.evaluate(() => {
    const banner = document.getElementById('hidden-banner');
    const proto = Document.prototype;
    const original = Object.getOwnPropertyDescriptor(proto, 'visibilityState');
    let shownWhenHidden = null, hiddenWhenVisible = null;
    try {
      Object.defineProperty(document, 'visibilityState', {configurable: true, get: () => 'hidden'});
      document.dispatchEvent(new Event('visibilitychange'));
      shownWhenHidden = banner ? banner.hidden === false : null;
      Object.defineProperty(document, 'visibilityState', {configurable: true, get: () => 'visible'});
      document.dispatchEvent(new Event('visibilitychange'));
      hiddenWhenVisible = banner ? banner.hidden === true : null;
    } finally {
      try { delete document.visibilityState; } catch (e) {}
    }
    return {shownWhenHidden, hiddenWhenVisible, restored: document.visibilityState === 'visible'};
  });
  assert.equal(visCheck.shownWhenHidden, true, 'background-tab notice should appear when the page is hidden');
  assert.equal(visCheck.hiddenWhenVisible, true, 'background-tab notice should disappear when the page is visible');
  console.log('5c. background-tab notice toggles with visibility', JSON.stringify(visCheck));

  // ---- website guest names are applied automatically; no NEW USER prompt ----
  await sleep(800);
  const hostGameName = await readProfileName('host');
  const guestGameName = await readProfileName('guest');
  assert.ok(hostGameName && !hostGameName.startsWith('ERR'), 'host profile name should be readable: ' + hostGameName);
  assert.ok(guestGameName && !guestGameName.startsWith('ERR'), 'guest profile name should be readable: ' + guestGameName);
  assert.equal(hostGameName, expectedGameName('host'), 'host in-game profile name should equal the lobby guest name');
  assert.equal(guestGameName, expectedGameName('guest'), 'guest in-game profile name should equal the lobby guest name');
  assert.equal(hostGameName, HOST_NAME, 'host in-game profile name should keep the Chinese lobby name');
  assert.equal(guestGameName, GUEST_NAME, 'guest in-game profile name should keep the Chinese lobby name');
  console.log('6. in-game profile names filled from lobby:', JSON.stringify({host: hostGameName, guest: guestGameName}));

  // ---- host clicks START ADVENTURE (skips intro in web build); guest follows SESSION_START ----
  await sleep(1500);
  let hostStarted = false;
  for (let i = 0; i < 8 && !hostStarted; i++) {
    await canvasClick('host', 0.72, i % 2 === 0 ? 0.20 : 0.24);
    await sleep(900);
    hostStarted = logs.host.some(line => line.includes('host start requested'));
  }
  assert.ok(hostStarted, 'host did not request a LAN session start (START ADVENTURE clicks failed)');
  assert.ok(await waitLog('guest', 'apply session start host=0', 20000), 'guest did not apply the host SESSION_START');
  console.log('7. host START ADVENTURE broadcast SESSION_START; guest applied the same start');

  // ---- advance the seed chooser to SCENE_PLAYING on both clients ----
  // A public-latency guest can trail the host by ~1s here; keep polling with a
  // generous budget and stop clicking the host once it is already in gameplay.
  let inGame = false;
  for (let i = 0; i < 16 && !inGame; i++) {
    const before = await readState('host');
    if (before[0] !== 3) await canvasClick('host', 0.5, 0.5);
    await sleep(1200);
    const [hs, gs] = [await readState('host'), await readState('guest')];
    console.log('   step', i, 'host', JSON.stringify(hs), 'guest', JSON.stringify(gs));
    inGame = hs[0] === 3 && gs[0] === 3;
  }
  assert.ok(inGame, 'both clients did not reach SCENE_PLAYING');
  await sleep(1500);
  const [hs, gs] = [await readState('host'), await readState('guest')];
  console.log('8. both in gameplay:', 'host', JSON.stringify(hs), 'guest', JSON.stringify(gs));
  // Guest frame pacing: per-tick TickSync lets the guest advance smoothly with
  // the host instead of freezing between every 5th-tick update.
  {
    const [h1, g1] = [(await readState('host'))[9], (await readState('guest'))[9]];
    await sleep(2000);
    const [h2, g2] = [(await readState('host'))[9], (await readState('guest'))[9]];
    const hostAdvance = h2 - h1, guestAdvance = g2 - g1;
    console.log('8b. 2s board update advance:', JSON.stringify({hostAdvance, guestAdvance}));
    assert.ok(hostAdvance > 20, 'host board should advance during gameplay: ' + hostAdvance);
    assert.ok(guestAdvance >= hostAdvance * 0.8, 'guest board should keep up with the host tick rate: ' + JSON.stringify({hostAdvance, guestAdvance}));
  }
  assert.equal(hs[1], 0, 'host game mode should be adventure');
  assert.equal(gs[1], 0, 'guest game mode should be adventure');
  assert.equal(hs[2], 1, 'host board level should be 1');
  assert.equal(gs[2], 1, 'guest board level should be 1');
  assert.equal(hs[3], 1, 'host LAN mode should be HOSTING (1)');
  assert.equal(gs[3], 4, 'guest LAN mode should be CONNECTED (4)');
  assert.equal(hs[4], 2, 'host lobby should show 2 players');
  assert.equal(gs[12], 3, 'guest client session state should be CONNECTED (3)');
  assert.equal(hs[7], gs[7], 'shared sun should match');
  assert.equal(hs[8], gs[8], 'wave count should match');
  await host.screenshot({path: path.join(evidenceDir, 'pvz1-lobby-host.png')});
  await guest.screenshot({path: path.join(evidenceDir, 'pvz1-lobby-guest.png')});

  // ---- gameplay action: host picks the seed packet and plants a Peashooter; both sides sync ----
  let planted = false;
  for (let attempt = 0; attempt < 4 && !planted; attempt++) {
    await canvasClick('host', 0.155, 0.07);
    await sleep(600);
    await canvasClick('host', 0.29, 0.55);
    await sleep(1100);
    const nowHost = await readState('host');
    planted = nowHost[6] >= 1 && nowHost[7] <= 50;
  }
  assert.ok(planted, 'host did not pick and plant a seed packet');
  await sleep(600);
  const [plantHost, plantGuest] = await waitStateMatch([6, 7], 10000);
  assert.equal(plantHost[6], 1, 'host should have exactly one planted Peashooter');
  assert.equal(plantHost[7], 50, 'host sun should drop from 150 to 50 after planting');
  assert.equal(plantGuest[6], plantHost[6], 'guest should see the host-planted Peashooter');
  assert.equal(plantGuest[7], plantHost[7], 'guest shared sun should match after host planting');
  await host.screenshot({path: path.join(evidenceDir, 'pvz1-gameplay-host.png')});
  await guest.screenshot({path: path.join(evidenceDir, 'pvz1-gameplay-guest.png')});
  console.log('9. host planting synced to guest:', JSON.stringify({plants: plantHost[6], sun: plantHost[7]}));

  // ---- sun collection: host clicks natural suns (debug coin positions) until the shared sun reaches 100 ----
  let sun = plantHost[7];
  const sunDeadline = Date.now() + 45000;
  while (Date.now() < sunDeadline && sun < 100) {
    const count = await coinCount('host');
    let clicked = false;
    for (let i = 0; i < count; i++) {
      const info = await coinInfo('host', i);
      if (!info || info.error) continue;
      const isSun = info.type === 4 || info.type === 5 || info.type === 6;
      if (!isSun || info.collecting || info.y < 80 || info.y > 560 || info.x < 0 || info.x > 800) continue;
      await canvasClick('host', info.x / 800, info.y / 600);
      clicked = true;
      await sleep(650);
      break;
    }
    if (!clicked) await sleep(700);
    sun = (await readState('host'))[7];
  }
  assert.ok(sun >= 100, 'host did not collect enough suns for a second Peashooter (sun=' + sun + ')');
  const [sunAfterHost, sunAfterGuest] = await waitStateMatch([6, 7], 10000);
  assert.equal(sunAfterGuest[7], sunAfterHost[7], 'shared sun should match after host sun collection');
  assert.ok(sunAfterGuest[7] >= 100, 'guest should see the collected shared sun: ' + sunAfterGuest[7]);
  sun = sunAfterHost[7];
  console.log('10. host collected natural suns; shared sun is now', sun);

  // ---- guest-initiated planting: guest picks the seed packet and plants at another tile ----
  let guestPlanted = false;
  for (let attempt = 0; attempt < 6 && !guestPlanted; attempt++) {
    await canvasClick('guest', 0.155, 0.07);
    // Public-link round trips: the guest's seed selection is applied at the
    // host-assigned tick, which can trail the click by >1s. Give it time,
    // then retry the tile click until the host sees the second plant.
    await sleep(1500);
    for (let tries = 0; tries < 3 && !guestPlanted; tries++) {
      await canvasClick('guest', 0.45, 0.55);
      await sleep(1200);
      const hs3 = await readState('host'), gs3 = await readState('guest');
      guestPlanted = hs3[6] >= 2 && gs3[6] >= 2;
    }
  }
  assert.ok(guestPlanted, 'guest did not plant a Peashooter');
  const [afterHostPlant, afterGuestPlant] = await waitStateMatch([6, 7], 10000);
  assert.equal(afterHostPlant[6], 2, 'host should show two plants after guest planting');
  assert.equal(afterGuestPlant[6], 2, 'guest should show two plants after its own planting');
  assert.equal(afterHostPlant[7], afterGuestPlant[7], 'shared sun should match after guest planting');
  await host.screenshot({path: path.join(evidenceDir, 'pvz1-gameplay2-host.png')});
  await guest.screenshot({path: path.join(evidenceDir, 'pvz1-gameplay2-guest.png')});
  console.log('11. guest-initiated planting synced to host:', JSON.stringify({plants: afterHostPlant[6], sun: afterHostPlant[7]}));

  // ---- background music (libopenmpt build): a tune should be selected and not disabled ----
  const music = await host.evaluate(() => {
    try {
      const read = selector => Module.ccall('pvzDebugMusicState', 'number', ['number'], [selector]);
      return {tune: read(0), disabled: read(1), paused: read(2)};
    } catch (e) { return {error: String(e)}; }
  });
  assert.ok(!music.error && music.tune > 0 && music.disabled === 0, 'background music should be active in gameplay: ' + JSON.stringify(music));
  console.log('12. background music state:', JSON.stringify(music));

  // ---- shared cursors: host cursor appears on guest, guest cursor appears on host ----
  await canvasClick('host', 0.35, 0.5);
  const hostCursorOnGuest = await waitCursor('guest', 0);
  await canvasClick('guest', 0.6, 0.6);
  const guestCursorOnHost = await waitCursor('host', 1);
  assert.ok(hostCursorOnGuest, 'guest did not receive the host cursor');
  assert.ok(guestCursorOnHost, 'host did not receive the guest cursor');
  console.log('13. shared cursors synced:', JSON.stringify({hostCursorOnGuest, guestCursorOnHost}));

  // ---- disconnect / wait / reconnect: cut the guest network, host must pause and wait; restore resumes ----
  const guestCdp = await guest.context().newCDPSession(guest);
  await guestCdp.send('Network.enable');
  await guestCdp.send('Network.emulateNetworkConditions', {offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0});
  const guestConnectedBefore = logs.guest.filter(line => line.includes('client connected player id=1')).length;
  const hostWaitingState = await waitUiBit(host, 1 << 5, true, 20000);
  assert.ok(hostWaitingState, 'host did not enter the waiting-for-peer state after guest went offline');
  let hostBannerText = '';
  {
    const bannerEnd = Date.now() + 8000;
    while (Date.now() < bannerEnd) {
      hostBannerText = await host.locator('#conn-banner').evaluate(el => el.hidden ? '' : el.textContent).catch(() => '');
      if (/等待.*(?:重连|重新连接)/.test(hostBannerText)) break;
      await sleep(250);
    }
  }
  assert.ok(/等待.*(?:重连|重新连接)/.test(hostBannerText), 'host should show a waiting-for-reconnect banner: ' + hostBannerText);
  await sleep(700);
  const hostTickA = (await readState('host'))[9];
  await sleep(1500);
  const hostTickB = (await readState('host'))[9];
  assert.equal(hostTickA, hostTickB, 'host board simulation should pause while the peer is offline');
  await host.screenshot({path: path.join(evidenceDir, 'pvz1-waiting-host.png')});
  await guest.screenshot({path: path.join(evidenceDir, 'pvz1-waiting-guest.png')});
  console.log('14. disconnect detected: host is waiting and its board is paused', JSON.stringify({hostBannerText, hostTick: hostTickB}));
  await guestCdp.send('Network.emulateNetworkConditions', {offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1});
  const hostResumedState = await waitUiBit(host, 1 << 5, false, 30000);
  assert.ok(hostResumedState, 'host did not clear the waiting state after the guest reconnected');
  assert.ok(await waitLog('host', 'peer reconnected id=1 caps=1', 20000), 'host should log the in-page guest resume (caps=1)');
  assert.ok(await waitLogCount('guest', 'client connected player id=1', guestConnectedBefore + 1, 20000), 'guest did not reconnect to the host');
  assert.ok(await waitUiBit(guest, 1 << 4, false, 10000), 'guest should leave the reconnecting state');
  await sleep(1500);
  const [afterReconnectHost, afterReconnectGuest] = await waitStateMatch([6, 7], 10000);
  assert.equal(afterReconnectHost[6], afterReconnectGuest[6], 'plant count should match after reconnect');
  assert.equal(afterReconnectHost[7], afterReconnectGuest[7], 'shared sun should match after reconnect');
  console.log('15. guest reconnected; session resumed and both sides match', JSON.stringify({host: afterReconnectHost, guest: afterReconnectGuest}));

  // ---- return-to-lobby button ----
  assert.ok(await host.locator('#return-lobby-btn').isVisible(), 'return-to-lobby button should be visible');
  await host.locator('#return-lobby-btn').click();
  await host.waitForURL(u => !u.pathname.includes('/pvz-coop/'), {timeout: 20000});
  const returned = new URL(host.url());
  assert.equal(returned.pathname, '/', 'return button should land on the lobby root');
  assert.equal(returned.searchParams.get('room'), roomName, 'return button should keep the room name');
  console.log('16. return-to-lobby button navigated back to', returned.pathname + returned.search);

  assert.deepEqual(errors, [], 'unexpected browser exceptions');
  console.log('PASS: lobby room -> pvz-coop standard page + auto-join -> SESSION_START -> level 1-1 gameplay -> host/guest planting + shared sun + music + Chinese names + cursors + disconnect wait/reconnect + return-to-lobby verified');
  if (externalOrigin) {
    await mkdir(evidenceDir, {recursive: true});
    await writeFile(path.join(evidenceDir, 'pvz1-origin-result.json'), JSON.stringify({
      origin: targetUrl, roomName, hostState: hs, guestState: gs, hostLog: logs.host, guestLog: logs.guest, errors,
      verifiedAt: new Date().toISOString(),
    }, null, 2));
  }
} catch (error) {
  console.error('FAIL:', error?.stack || error);
  console.error('page errors:', errors);
  for (const role of ['host', 'guest']) {
    const page = pages[role];
    if (!page) continue;
    try { await page.screenshot({path: path.join(evidenceDir, `pvz1-fail-${role}.png`)}); } catch {}
    try { console.log(role, 'url=', page.url(), 'text=', (await page.evaluate(() => document.body.innerText)).slice(-300).replace(/\n/g, ' | ')); } catch {}
    try { console.log(role, 'state=', JSON.stringify(await readState(role))); } catch {}
  }
  process.exitCode = 1;
} finally {
  for (const role of ['host', 'guest']) await browsers[role]?.close().catch(() => {});
  await app?.close().catch(() => {});
  if (!process.exitCode) await rm(temporary, {recursive: true, force: true}).catch(() => {});
}
