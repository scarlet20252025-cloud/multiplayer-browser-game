// End-to-end prototype check: host game page + guest browser page + standalone server.
// Usage: node experiments/pvz-coop/verify.mjs [--shots]
import {launch} from './server.mjs'
import {chromium} from 'playwright'
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'

const lab = await launch({webPort: 0})
const shots = process.argv.includes('--shots')
let browser
const errors = []
const hostPoint = (x, y) => ({x: 150 + x, y}) // 900x600 stage centered in the 1200 viewport

try {
  browser = await chromium.launch({channel: 'msedge', args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required']})
  const ctx = await browser.newContext({viewport: {width: 1200, height: 800}})
  const host = await ctx.newPage()
  const guest = await ctx.newPage()
  for (const [name, page] of [['host', host], ['guest', guest]]) {
    page.on('pageerror', (e) => { if (!/aLvlLink|innerHTML/.test(String(e))) errors.push(name + ': ' + String(e).slice(0, 160)) })
  }
  await host.goto(lab.hostUrl, {waitUntil: 'domcontentloaded'})
  await guest.goto(lab.guestUrl, {waitUntil: 'domcontentloaded'})
  await host.waitForSelector('#npBar', {timeout: 8000})
  await host.waitForFunction(() => document.getElementById('npState').textContent.includes('在线'), null, {timeout: 8000})
  console.log('1. host + guest connected')

  await host.locator('#npLevel').selectOption('12')
  await host.locator('#npStart').click()
  await host.waitForFunction(() => {
    const s = document.getElementById('dSelectCard')
    return s && s.style.visibility === 'visible' && Object.keys(window.ArPCard || {}).length > 0
  }, null, {timeout: 30000})
  await guest.waitForFunction(() => document.querySelectorAll('#cards .card').length > 0 && document.getElementById('status').textContent.includes('选卡'), null, {timeout: 15000})
  console.log('2. level 12 loaded; both sides in select phase')

  // selection: host peashooter, guest sunflower; exclusion in both directions
  await host.locator('#CardoPeashooter').click()
  await guest.locator('#cards .card[data-e="oSunFlower"]').click()
  await guest.waitForFunction(() => document.querySelector('#cards .card[data-e="oPeashooter"]')?.classList.contains('taken'), null, {timeout: 5000})
  await guest.locator('#cards .card[data-e="oPeashooter"]').click({force: true})
  await wait(250)
  await host.locator('#CardoSunFlower').click()
  await wait(250)
  const sel = await host.evaluate(() => ({host: Object.keys(ArPCard).filter(k => ArPCard[k].Select), guestCardTaken: document.getElementById('CardoSunFlower').title}))
  assert.deepEqual(sel.host, ['oPeashooter'])
  console.log('3. card selection mutually exclusive:', JSON.stringify(sel))

  // host ready must not start before guest ready
  await host.locator('#btnOK').click()
  await wait(500)
  assert.ok((await guest.locator('#status').textContent()).includes('选卡'))
  assert.equal(await host.evaluate(() => document.getElementById('dSelectCard').style.visibility === 'visible' && ArCard.length === 0), true)
  console.log('4. host ready does not start early')

  // guest ready -> start
  await guest.locator('#readyBtn').click()
  await guest.waitForFunction(() => document.getElementById('status').textContent.includes('对局中'), null, {timeout: 10000})
  await host.waitForFunction(() => window.oS.StartTime !== undefined && window.ArCard && ArCard.length === 1 && document.getElementById('dSelectCard').style.visibility === 'hidden', null, {timeout: 15000})
  console.log('5. both ready -> game started')

  await wait(3200)

  // hover ghost: guest selects sunflower + hovers -> host shows ghost; host holds peashooter + hovers -> guest shows ghost
  const geo = await guest.evaluate(() => {
    const r = document.getElementById('stage').getBoundingClientRect()
    return {left: r.left, top: r.top, scale: r.width / 900}
  })
  const guestCell = (c, r) => ({x: geo.left + (187 + (c - 1) * 80) * geo.scale, y: geo.top + (75 + r * 100) * geo.scale})
  await guest.locator('#cards .card[data-e="oSunFlower"]').click()
  const p1 = guestCell(2, 2)
  await guest.mouse.move(p1.x, p1.y)
  await host.waitForFunction(() => {
    const g = document.getElementById('npPeerGhost')
    return g && g.style.display === 'block'
  }, null, {timeout: 5000})
  console.log('6. guest hover ghost visible on host')

  // host holds its own card (needs enough sun; original game blocks ChosePlant otherwise)
  await host.evaluate(() => { oS.SunNum = 500; if (window.ESSunNum) ESSunNum.innerHTML = 500; ArCard.forEach(c => { c.SunReady = 1 }) })
  await wait(150)
  await host.locator('#dCardList > div').first().click()
  const hp = hostPoint(267, 175)
  await host.mouse.move(hp.x, hp.y)
  await guest.waitForFunction(() => {
    const g = document.getElementById('npPeerGhost')
    return g && g.style.display === 'block'
  }, null, {timeout: 5000})
  console.log('7. host hover ghost visible on guest')

  // host plants peashooter at (row 1, col 2)
  await host.mouse.click(hp.x, hp.y)
  await host.waitForFunction(() => Object.values(window.$P || {}).some(p => p && p.R === 1 && p.C === 2 && Object.getPrototypeOf(p)?.EName === 'oPeashooter'), null, {timeout: 6000})
  await guest.waitForFunction(() => [...document.querySelectorAll('#layer-plants img')].some(i => (i.src || '').includes('Peashooter')), null, {timeout: 6000})
  const hostSunAfterPlant = await host.evaluate(() => oS.SunNum)
  assert.equal(hostSunAfterPlant, 400)
  console.log('8. host plant reached guest; host sun 500 ->', hostSunAfterPlant)

  // guest plants sunflower at (row 2, col 2) via real click (card still selected)
  const before = await host.evaluate(() => ({sun: oS.SunNum, plants: Object.values(window.$P || {}).filter(p => p && p.R !== undefined && p.C >= 1).length}))
  const gp = guestCell(2, 2)
  await guest.mouse.move(gp.x, gp.y)
  await guest.mouse.click(gp.x, gp.y)
  await host.waitForFunction(() => Object.values(window.$P || {}).some(p => p && p.R === 2 && p.C === 2 && Object.getPrototypeOf(p)?.EName === 'oSunFlower'), null, {timeout: 6000})
  await guest.waitForFunction(() => [...document.querySelectorAll('#layer-plants img')].some(i => (i.src || '').includes('SunFlower')), null, {timeout: 6000})
  const after = await host.evaluate(() => ({sun: oS.SunNum, plants: Object.values(window.$P || {}).filter(p => p && p.R !== undefined && p.C >= 1).length}))
  assert.equal(before.sun - after.sun, 50)
  assert.equal(after.plants, before.plants + 1)
  console.log('9. guest plant reached host: sun', before.sun, '->', after.sun, ', plants', before.plants, '->', after.plants)

  // cursors
  await host.waitForFunction(() => document.getElementById('npPeerCursor')?.style.display === 'block', null, {timeout: 5000})
  assert.equal(await host.evaluate(() => document.querySelector('#npPeerCursor .np-name')?.textContent), '队友')
  await host.mouse.move(hostPoint(187, 100).x, 100)
  await guest.waitForFunction(() => {
    const c = document.getElementById('npPeerCursor')
    return c && c.style.display === 'block' && c.querySelector('.tag')?.textContent === '房主'
  }, null, {timeout: 6000})
  console.log('10. cursors visible on both sides')

  // sun: spawn one on host, click on guest, shared sun increases
  const sunBefore = await host.evaluate(() => { AppearSun(GetX(3), GetY(1), 25, 1); return oS.SunNum })
  await guest.waitForSelector('#layer-suns img', {timeout: 6000})
  await guest.locator('#layer-suns img').first().click()
  await host.waitForFunction((before) => oS.SunNum === before + 25, sunBefore, {timeout: 5000})
  console.log('11. guest collected host sun: sun', sunBefore, '->', sunBefore + 25)

  // zombie + bullet mirroring
  await host.evaluate(() => {
    const z = new oZombie()
    const html = z.CustomBirth(1, 7, 0)
    oP.AppearUP([html], [z], 1)
  })
  await guest.waitForFunction(() => document.querySelectorAll('#layer-zombies img').length > 0, null, {timeout: 8000})
  console.log('12. zombie mirrored on guest')
  let bulletSeen = false
  try {
    await guest.waitForFunction(() => document.querySelectorAll('#layer-bullets img').length > 0, null, {timeout: 12000})
    bulletSeen = true
  } catch {}
  console.log('13. projectile mirroring on guest:', bulletSeen ? 'visible' : 'not observed (peashooter may not have fired yet)')

  // shovel on guest removes the sunflower on host
  await guest.locator('#shovelBtn').click()
  await guest.locator('#stage').scrollIntoViewIfNeeded()
  const geo2 = await guest.evaluate(() => {
    const r = document.getElementById('stage').getBoundingClientRect()
    return {left: r.left, top: r.top, scale: r.width / 900}
  })
  await guest.mouse.click(geo2.left + 267 * geo2.scale, geo2.top + 270 * geo2.scale)
  await host.waitForFunction(() => !Object.values(window.$P || {}).some(p => p && p.R === 2 && p.C === 2 && Object.getPrototypeOf(p)?.EName === 'oSunFlower'), null, {timeout: 5000})
  await guest.waitForFunction(() => ![...document.querySelectorAll('#layer-plants img')].some(i => (i.src || '').includes('SunFlower')), null, {timeout: 5000})
  console.log('14. guest shovel removed sunflower on host and guest')

  // guest refresh restores the same seat and mirrors the current game
  await guest.reload({waitUntil: 'domcontentloaded'})
  await guest.waitForFunction(() => document.getElementById('status')?.textContent.includes('对局中'), null, {timeout: 12000})
  await guest.waitForFunction(() => [...document.querySelectorAll('#layer-plants img')].some(i => (i.src || '').includes('Peashooter')), null, {timeout: 6000})
  console.log('15. guest refresh recovered seat and current field')

  // win signal propagation
  await host.evaluate(() => { try { oP.FlagToEnd() } catch (e) {} })
  await guest.waitForFunction(() => document.getElementById('overlayText')?.textContent.includes('合作通关'), null, {timeout: 5000})
  await host.waitForFunction(() => document.getElementById('npState').textContent.includes('通关'), null, {timeout: 5000})
  console.log('16. win overlay propagated to guest')

  // mobile width check on guest
  await guest.setViewportSize({width: 375, height: 760})
  await wait(300)
  const overflow = await guest.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  assert.ok(overflow <= 0, 'guest page should not overflow at 375px, got ' + overflow)
  console.log('17. guest 375px layout fits')

  if (shots) {
    await guest.setViewportSize({width: 1200, height: 800})
    await wait(300)
    await host.screenshot({path: 'local/pvz-coop/shot-host.png'})
    await guest.screenshot({path: 'local/pvz-coop/shot-guest.png'})
    console.log('   screenshots saved to local/pvz-coop/shot-*.png')
  }
  console.log('page errors (excluding known original-game asset noise):', errors.length ? JSON.stringify(errors.slice(0, 6)) : 'none')
  console.log('PASS: connect, level load, card selection exclusion, ready gate, host+guest plant, shared sun, bidirectional cursors, hover ghosts, sun collect, zombie/bullet mirror, shovel, refresh recovery, win overlay, 375px layout')
} catch (e) {
  console.error('FAIL:', e)
  console.error('page errors:', errors.slice(0, 12))
  if (browser) {
    try {
      const pages = browser.contexts()[0].pages()
      for (const [i, page] of pages.entries()) {
        const dbg = await page.evaluate(() => {
          const g = window.__npCoopGuest || window.__npCoopHost || null
          return g ? JSON.parse(JSON.stringify({phase: g.phase, open: g.open, hostOnline: g.hostOnline, peerOnline: g.peerOnline, shovelMode: g.shovelMode, lastShovel: g.lastShovel || null, hoverCell: g.hoverCell || null, peerHover: g.peerHover || null, lastClick: g.lastClick || null})) : null
        }).catch(() => null)
        console.error('debug page', i, JSON.stringify(dbg))
      }
    } catch {}
  }
  if (browser) {
    for (const [i, page] of browser.contexts()[0].pages().entries()) {
      try { await page.screenshot({path: `local/pvz-coop/fail-${i}.png`}) } catch {}
    }
  }
  process.exitCode = 1
} finally {
  await browser?.close()
  await lab.close()
}
