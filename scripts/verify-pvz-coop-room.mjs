#!/usr/bin/env node
// Real two-browser acceptance for pvz-coop through the unified lobby UI.
// Usage: node scripts/verify-pvz-coop-room.mjs [--port 19622] [--headed]
import path from 'node:path';
import os from 'node:os';
import {mkdtemp, rm} from 'node:fs/promises';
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
const temporary = await mkdtemp(path.join(os.tmpdir(), 'pvz-coop-room-'));
let app, browser, host, guest;
const errors = [];
const click = (page, selector) => page.locator(selector).first().evaluate(el => el.click());
async function dismiss(page) {
  const save = page.locator('[data-action="save-profile"]');
  if (await save.count() && await save.first().isVisible().catch(() => false)) await save.first().evaluate(el => el.click());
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
  browser = await chromium.launch({channel: 'msedge', headless: !headed,
    args: ['--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows']});
  const context = await browser.newContext({viewport: {width: 1280, height: 860}});
  host = await context.newPage();
  guest = await context.newPage();
  for (const [name, page] of [['host', host], ['guest', guest]]) {
    page.on('pageerror', error => {
      const text = String(error);
      if (!/aLvlLink|setting 'innerHTML'|AbortError: The play\(\) request was interrupted/.test(text)) errors.push(name + ': ' + text.slice(0, 200));
    });
  }
  host.setDefaultTimeout(30000);
  guest.setDefaultTimeout(30000);

  // ---- lobby: create + join + propose/confirm level 12 ----
  await host.goto(targetUrl, {waitUntil: 'domcontentloaded'});
  await host.locator('[data-action="focus-create"][data-game="pvz-coop"]').first().waitFor({timeout: 20000});
  await dismiss(host);
  await click(host, '[data-action="focus-create"][data-game="pvz-coop"]');
  const roomName = 'QA-pvz-' + Date.now().toString(36);
  const password = 'pvz-coop-qa';
  await host.locator('#create-name').fill(roomName);
  await host.locator('#create-password').fill(password);
  await click(host, '[data-action="create-room"]');
  await host.locator('[data-action="level"][data-game="pvz-coop"]').first().waitFor({timeout: 15000});
  console.log('1. room created:', roomName);

  await guest.goto(host.url(), {waitUntil: 'domcontentloaded'});
  await dismiss(guest);
  await guest.locator('#join-password').waitFor({timeout: 15000});
  await guest.locator('#join-password').fill(password);
  await click(guest, '[data-action="confirm-join"]');
  await guest.locator('[data-action="level"][data-game="pvz-coop"]').first().waitFor({timeout: 15000});
  await host.waitForFunction(() => {
    const b = document.querySelector('[data-action="level"][data-game="pvz-coop"][data-level="12"]');
    return b && !b.disabled;
  }, null, {timeout: 15000});
  console.log('2. peer joined; level cards enabled');

  await click(host, '[data-action="level"][data-game="pvz-coop"][data-level="12"]');
  await guest.locator('[data-action="confirm-level"]').waitFor({timeout: 15000});
  await click(guest, '[data-action="confirm-level"]');
  await Promise.all([
    host.waitForURL('**/pvz-coop/host.html?*', {timeout: 30000}),
    guest.waitForURL('**/pvz-coop/guest.html?*', {timeout: 30000}),
  ]);
  console.log('3. both navigated to host.html / guest.html');

  // ---- host + guest connect; host auto-loads level 12 ----
  await host.locator('#npBar').waitFor({timeout: 15000});
  await host.waitForFunction(() => window.__npCoopHost && window.__npCoopHost.phase === 'select', null, {timeout: 45000});
  await guest.waitForFunction(() => document.querySelectorAll('#cards .card').length > 0 && document.getElementById('status').textContent.includes('选卡'), null, {timeout: 30000});
  const names = await host.evaluate(() => ({host: window.__npCoopHost.hostName, guest: window.__npCoopHost.guestName}));
  console.log('4. level 12 loaded in select phase; names:', JSON.stringify(names));

  // ---- card selection exclusion ----
  await click(host, '#CardoPeashooter');
  await click(guest, '#cards .card[data-e="oSunFlower"]');
  await host.waitForFunction(() => document.getElementById('CardoSunFlower')?.title === '队友已选', null, {timeout: 8000});
  await guest.waitForFunction(() => document.querySelector('#cards .card[data-e="oPeashooter"]')?.classList.contains('taken'), null, {timeout: 8000});
  console.log('5. mutual exclusion: host picked Peashooter, guest picked SunFlower');

  // ---- host ready first does not start; guest ready starts ----
  await click(host, '#btnOK');
  await sleep(500);
  assert.equal(await host.evaluate(() => window.__npCoopHost.phase), 'select');
  assert.ok((await guest.locator('#status').textContent()).includes('选卡'));
  await click(guest, '#readyBtn');
  await host.waitForFunction(() => window.__npCoopHost.phase === 'playing', null, {timeout: 15000});
  await guest.waitForFunction(() => document.getElementById('status').textContent.includes('对局中'), null, {timeout: 15000});
  await sleep(3000);
  console.log('6. ready gate works; both in playing phase');

  const guestCell = (c, r) => guest.evaluate(([c, r]) => {
    const s = window.__npCoopGuest.snap;
    const rect = document.getElementById('stage').getBoundingClientRect();
    return {x: rect.left + s.gridX[c - 1] * rect.width / 900, y: rect.top + s.gridY[r] * rect.height / 600};
  }, [c, r]);
  const hostCell = (c, r) => host.evaluate(([c, r]) => {
    const rect = document.getElementById('dAll').getBoundingClientRect();
    return {x: rect.left + GetX(c), y: rect.top + GetY(r)};
  }, [c, r]);

  // ---- guest hover ghost + guest plant ----
  await click(guest, '#cards .card[data-e="oSunFlower"]');
  const g22 = await guestCell(2, 2);
  await guest.mouse.move(g22.x, g22.y);
  await host.waitForFunction(() => document.getElementById('npPeerGhost')?.style.display === 'block', null, {timeout: 6000});
  await guest.mouse.click(g22.x, g22.y);
  await host.waitForFunction(() => Object.values(window.$P || {}).some(p => p && p.R === 2 && p.C === 2 && Object.getPrototypeOf(p)?.EName === 'oSunFlower'), null, {timeout: 8000});
  await guest.waitForFunction(() => [...document.querySelectorAll('#layer-plants img')].some(i => (i.src || '').includes('SunFlower')), null, {timeout: 8000});
  assert.equal(await host.evaluate(() => oS.SunNum), 0);
  console.log('7. guest hover ghost + guest-planted SunFlower mirrored on host (sun 50 -> 0)');

  // ---- spawn four suns on host; guest collects -> shared sun ----
  await host.evaluate(() => {
    for (const [c, r] of [[3, 1], [4, 1], [5, 2], [6, 2]]) AppearSun(GetX(c), GetY(r), 25, 1);
  });
  await guest.waitForFunction(() => document.querySelectorAll('#layer-suns img').length >= 4, null, {timeout: 8000});
  let tries = 0;
  while (await host.evaluate(() => oS.SunNum) < 100 && tries++ < 15) {
    const img = guest.locator('#layer-suns img').first();
    if (await img.count()) { await img.evaluate(el => el.click()).catch(() => {}); }
    await sleep(250);
  }
  assert.ok((await host.evaluate(() => oS.SunNum)) >= 100, 'guest must be able to collect suns for shared sun');
  console.log('8. guest collected suns; shared sun is now', await host.evaluate(() => oS.SunNum));

  // ---- host picks Peashooter, hover ghost on guest, plant ----
  await click(host, '#dCardList > div');
  const h12 = await hostCell(2, 1);
  await host.mouse.move(h12.x, h12.y);
  await guest.waitForFunction(() => document.getElementById('npPeerGhost')?.style.display === 'block', null, {timeout: 6000});
  await host.mouse.click(h12.x, h12.y);
  await host.waitForFunction(() => Object.values(window.$P || {}).some(p => p && p.R === 1 && p.C === 2 && Object.getPrototypeOf(p)?.EName === 'oPeashooter'), null, {timeout: 8000});
  await guest.waitForFunction(() => [...document.querySelectorAll('#layer-plants img')].some(i => (i.src || '').includes('Peashooter')), null, {timeout: 8000});
  console.log('9. host hover ghost on guest + host-planted Peashooter mirrored to guest; sun =', await host.evaluate(() => oS.SunNum));

  // ---- cursors: host -> guest, guest -> host ----
  await guest.waitForFunction(name => {
    const c = document.getElementById('npPeerCursor');
    return c && c.style.display === 'block' && c.querySelector('.tag')?.textContent === name;
  }, names.host, {timeout: 6000});
  const g43 = await guestCell(4, 3);
  await guest.mouse.move(g43.x, g43.y);
  await host.waitForFunction(name => {
    const c = document.getElementById('npPeerCursor');
    return c && c.style.display === 'block' && c.querySelector('.np-name')?.textContent === name;
  }, names.guest, {timeout: 6000});
  console.log('10. shared cursors visible: guest sees', names.host, ', host sees', names.guest);

  // ---- shovel on guest removes sunflower everywhere ----
  await click(guest, '#shovelBtn');
  await guest.locator('#stage').scrollIntoViewIfNeeded();
  const sg = await guestCell(2, 2);
  await guest.mouse.click(sg.x, sg.y);
  await host.waitForFunction(() => !Object.values(window.$P || {}).some(p => p && p.R === 2 && p.C === 2 && Object.getPrototypeOf(p)?.EName === 'oSunFlower'), null, {timeout: 8000});
  await guest.waitForFunction(() => ![...document.querySelectorAll('#layer-plants img')].some(i => (i.src || '').includes('SunFlower')), null, {timeout: 8000});
  console.log('11. guest shovel removed SunFlower on host and guest');

  // ---- guest refresh restores seat and current field ----
  await guest.reload({waitUntil: 'domcontentloaded'});
  await guest.waitForFunction(() => document.getElementById('status')?.textContent.includes('对局中'), null, {timeout: 20000});
  await guest.waitForFunction(() => [...document.querySelectorAll('#layer-plants img')].some(i => (i.src || '').includes('Peashooter')), null, {timeout: 8000});
  await host.waitForFunction(() => document.getElementById('npState')?.textContent.includes('队友在线'), null, {timeout: 8000});
  console.log('12. guest reload restored its seat and live snapshot');

  // ---- returning to lobby ends the match for the other side ----
  await click(host, '#npBack');
  await guest.waitForFunction(() => document.getElementById('overlayText')?.textContent.includes('对局已结束'), null, {timeout: 10000});
  await host.waitForFunction(() => !location.pathname.includes('/pvz-coop/'), null, {timeout: 15000}).catch(() => {});
  console.log('13. leaving from host ended the match for guest; host returned to', new URL(host.url()).pathname + new URL(host.url()).search);

  console.log('page errors (unexpected):', errors.length ? errors : 'none');
  console.log('PASS: lobby room -> confirm -> level 12 -> host/guest sync (select exclusion, ready gate, hover ghosts, plant both ways, shared sun, cursors, shovel, refresh recovery, leave/ended)');
} catch (error) {
  console.error('FAIL:', error?.stack || error);
  console.error('page errors:', errors);
  for (const [name, page] of [['host', host], ['guest', guest]]) {
    try { await page.screenshot({path: path.join(temporary, `fail-${name}.png`), fullPage: true}); } catch {}
    try { console.log(name, 'url=', page.url(), 'text=', (await page.evaluate(() => document.body.innerText)).slice(-400).replace(/\n/g, ' | ')); console.log(name, 'state=', await page.evaluate(() => { const st = window.__npCoopHost || window.__npCoopGuest; return JSON.stringify({phase: st && st.phase, level: st && st.level, lastError: st && st.lastError, hostReady: st && st.hostReady, guestReady: st && st.guestReady, started: st && st.started, guestSel: st && st.guestSel ? [...st.guestSel] : undefined, notice: st && st.notice, oS: window.oS && {lvl: oS.Lvl, now: typeof oSym !== 'undefined' && oSym.Now, sel: document.getElementById('dSelectCard') && document.getElementById('dSelectCard').style.visibility, ArCard: window.ArCard && ArCard.length, btnOK: (() => { const b = document.getElementById('btnOK'); return b && {disabled: b.disabled, value: b.value, hooked: !!b.__npHooked, onclick: String(b.onclick).slice(0, 60)} })()}}); }).catch(() => '')); } catch {}
  }
  console.log('failure screenshots kept in', temporary);
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  await app?.close().catch(() => {});
  if (!process.exitCode) await rm(temporary, {recursive: true, force: true}).catch(() => {});
}
