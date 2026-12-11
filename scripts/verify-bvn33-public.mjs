#!/usr/bin/env node
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {randomBytes} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';

const origin = new URL(process.argv[2] ?? 'http://39.108.93.52:10011').origin;
const plaza = origin + '/';
const gamePath = '/bvn33/';
const room = '公网 BVN 验收-' + randomBytes(3).toString('hex');
const password = 'public-test-only';
const browser = await chromium.launch({args: ['--no-proxy-server', '--enable-unsafe-swiftshader', '--use-angle=swiftshader']});
const pages = [];
const errors = [];
const sockets = [];
try {
  for (let seat = 0; seat < 2; seat++) {
    const page = await browser.newPage({viewport: {width: 960, height: 720}});
    page.setDefaultTimeout(30_000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('requestfailed', request => errors.push(`${new URL(request.url()).pathname}: ${request.failure()?.errorText}`));
    page.on('websocket', socket => sockets.push(new URL(socket.url()).pathname));
    pages.push(page);
  }
  const [first, second] = pages;
  await first.goto(plaza);
  await first.locator('[data-action="save-profile"]').click();
  await first.locator('[data-action="focus-create"][data-game="bvn33"]').click();
  await first.locator('#create-name').fill(room);
  await first.locator('#create-password').fill(password);
  await first.locator('[data-action="create-room"]').click();
  await first.locator('.room-layout').waitFor();
  await second.goto(plaza + '?room=' + encodeURIComponent(room));
  await second.locator('[data-action="save-profile"]').click();
  await second.locator('#join-password').fill(password);
  await second.locator('[data-action="confirm-join"]').click();
  await second.locator('.room-layout').waitFor();
  await first.locator('[data-action="level"][data-game="bvn33"]:not(.disabled)').click();
  await second.locator('[data-action="confirm-level"]').click();
  await Promise.all(pages.map((page, index) => page.waitForFunction(
    seat => document.querySelector('#identity')?.textContent.includes('P' + seat), index + 1)));
  await Promise.all(pages.map(page => page.waitForFunction(
    () => window.netState?.stage.endsWith('::SelectFighterStage'), null, {timeout: 100_000})));
  console.log('公网 BVN 两席位已到达角色选择');
  for (const page of pages) {
    const volume = () => page.evaluate(() => document.querySelector('#engine').contentWindow.gamePlayer.ruffle().volume);
    assert.equal(await volume(), 0, 'BVN must preserve its initially muted state');
    await page.locator('#sound').click();
    await page.waitForFunction(() => Math.abs(document.querySelector('#engine').contentWindow.gamePlayer.ruffle().volume - 0.4) < 1e-6);
    assert.ok(Math.abs(await volume() - 0.4) < 1e-6, 'Enabled BVN sound must use 40% volume');
    await page.locator('#sound').click();
    await page.waitForFunction(() => document.querySelector('#engine').contentWindow.gamePlayer.ruffle().volume === 0);
  }
  const press = async (page, key) => { await page.keyboard.down(key); await delay(130); await page.keyboard.up(key); await delay(330); };
  const state = page => page.evaluate(() => window.netState);
  for (const field of ['fighter1', 'fuzhu']) {
    for (let attempt = 0; attempt < 8; attempt++) {
      const current = await state(first);
      if (current?.select1?.[field] && current?.select2?.[field]) break;
      for (let seat = 0; seat < 2; seat++) {
        if (!(await state(first))?.['select' + (seat + 1)]?.[field]) await press(pages[seat], 'j');
      }
    }
  }
  for (let attempt = 0; attempt < 5; attempt++) {
    if ((await state(first))?.map || (await state(first))?.stage.endsWith('::LoadingState')) break;
    await press(first, 'j');
  }
  await Promise.all(pages.map(page => page.waitForFunction(
    () => window.netState?.active && window.netState.stage.endsWith('::GameState'), null, {timeout: 50_000})));
  const start = await state(first);
  for (let attempt = 0; attempt < 26; attempt++) {
    const current = await state(first);
    if (current.p1[3] < start.p1[3] && current.p2[3] < start.p2[3]) break;
    const fighters = [current.p1, current.p2];
    for (let seat = 0; seat < 2; seat++) {
      const distance = fighters[1 - seat][1] - fighters[seat][1];
      if (Math.abs(distance) > 70) {
        const direction = distance > 0 ? 'd' : 'a';
        await pages[seat].keyboard.down(direction);
        await delay(270);
        await pages[seat].keyboard.up(direction);
      }
      await press(pages[seat], attempt % 3 === 0 ? 'u' : 'j');
    }
  }
  const end = await state(first);
  assert(end.p1[3] < start.p1[3] && end.p2[3] < start.p2[3], '公网战斗未产生双方 HP 变化');
  assert.deepEqual(errors, []);
  assert(sockets.includes('/bvn33/socket'), '公网未使用 BVN lockstep websocket');
  console.log(JSON.stringify({ok: true, origin, fighters: [start.p1[0], start.p2[0]], map: start.map,
    hpLost: [start.p1[3] - end.p1[3], start.p2[3] - end.p2[3]], sockets, errors}, null, 2));
} finally {
  await browser.close();
}
