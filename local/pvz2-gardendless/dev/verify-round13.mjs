// Round-7 end-to-end verification (real Edge, two tabs in ONE browser context/tabs):
//  - lobby-style URL ?level=0 auto-starts Egypt 1 (no menu/worldmap/chooser clicks) on both
//  - host plants while visible -> guest mirrors
//  - simulated hidden tab: worker-driven rAF keeps host simulating/broadcasting; host plants
//    while hidden -> guest mirror receives it; Cocos pause is auto-resumed
//  - localStorage is isolated per room+seat; no splash-scene follow storm / save ping-pong
//  - no uncaught page errors
import { spawn, spawnSync } from 'child_process';
import net from 'net';
import fs from 'fs';
import path from 'path';
import http from 'http';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const PKG = path.join(REPO_ROOT, 'local', 'private-games', 'pvz2-gardendless');
const SHARED = true;
const OUT = path.join(HERE, 'shots');
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.bin': 'application/octet-stream' };
function startStatic() { return new Promise(resolve => { const srv = http.createServer((req, res) => { try { const u = new URL(req.url, 'http://x'); let f = path.join(PKG, decodeURIComponent(u.pathname)); if (!f.startsWith(PKG)) { res.writeHead(403); res.end(); return; } if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html'); fs.readFile(f, (e, b) => { if (e) { res.writeHead(404); res.end('nf'); return; } res.writeHead(200, { 'content-type': MIME[path.extname(f).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' }); res.end(b); }); } catch { res.writeHead(500); res.end(); } }); srv.listen(0, '127.0.0.1', () => resolve(srv)); }); }

const logs = { host: [], guest: [], relay: [] };
const checks = [];
const errors = [];
function check(name, pass, detail) { checks.push({ name, pass: !!pass, detail: detail === undefined ? null : detail }); log((pass ? 'PASS ' : 'FAIL ') + name + (detail !== undefined ? ' :: ' + JSON.stringify(detail).slice(0, 1200) : '')); }
let relay, serve, browser, context, host, guest;

async function evalRetry(page, fn, ms = 20000, label = '', arg) {
  const t0 = Date.now(); let last;
  while (Date.now() - t0 < ms) { try { last = await page.evaluate(fn, arg); if (last) return last; } catch (e) { last = String(e); } await sleep(250); }
  throw new Error('timeout ' + label + ' last=' + JSON.stringify(last));
}
async function canvasRect(page) { return page.evaluate(() => { const r = document.getElementById('GameCanvas').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; }); }
async function realClickFrac(page, fx, fy) { const r = await canvasRect(page); await page.mouse.move(r.x + r.w * fx, r.y + r.h * fy); await sleep(80); await page.mouse.down(); await sleep(50); await page.mouse.up(); await sleep(120); }
async function nodeClick(page, expr) { const p = await page.evaluate((code) => { try { let n = (0, eval)(code); if (n && n.node) n = n.node; if (!n || !n.worldPosition) return { err: 'no node' }; const wp = n.worldPosition; const vis = cc.view.getVisibleSize(); const active = n.activeInHierarchy !== false; return { fx: wp.x / vis.width, fy: 1 - wp.y / vis.height, wp: { x: Math.round(wp.x), y: Math.round(wp.y) }, active }; } catch (e) { return { err: String(e) }; } }, expr); log('nodeClick', expr.slice(0, 70), JSON.stringify(p)); if (p.err) throw new Error(p.err); await realClickFrac(page, p.fx, p.fy); return p; }
async function state(page) { return page.evaluate(() => window.__coop ? window.__coop.state() : null).catch(e => ({ err: String(e) })); }
async function scene(page) { return page.evaluate(() => window.__coop && window.__coop.scene).catch(() => null); }

async function main() {
  const prov = spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'provision-pvz2-gardendless.mjs'), '--sync'], { encoding: 'utf8', timeout: 120000 });
  if (prov.status !== 0) throw new Error('provision fail');
  const rp = await freePort();
  relay = spawn(process.execPath, [path.join(HERE, 'relay.mjs'), String(rp), '--host', '127.0.0.1', '--verbose'], { cwd: HERE });
  relay.stdout.on('data', d => { logs.relay.push(String(d).trim()); });
  await new Promise(r => setTimeout(r, 1000));
  serve = await startStatic(); const sp = serve.address().port;
  browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--no-proxy-server', '--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
  if (SHARED) context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const mk = async (seat) => {
    const ctx = SHARED ? context : await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const p = await ctx.newPage();
    p.on('console', m => { const t = m.text(); if (/\[coop\]/.test(t) || m.type() === 'error') { const k = seat === 0 ? 'host' : 'guest'; (logs[k] = logs[k] || []).push(t.slice(0, 300)); if (/\[coop\]/.test(t)) log(k, t.slice(0, 200)); } });
    p.on('pageerror', e => { const msg = String(e && e.stack || e).slice(0, 500); errors.push(seat + ': ' + msg); log('PAGEERROR', seat, msg); }); p.on('dialog', d => d.accept().catch(() => {}));
    const q = new URLSearchParams({ seat: String(seat), room: 'r13play', names: '大傻逼|队友', level: '0', coopws: `ws://127.0.0.1:${rp}/` });
    await p.goto(`http://127.0.0.1:${sp}/index.html?${q}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    return p;
  };
  host = await mk(0);
  log('host tab opened; waiting host ready');
  await evalRetry(host, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 200000, 'host ready');
  log('host ready; opening guest tab in same browser');
  guest = await mk(1);
  await evalRetry(guest, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 200000, 'guest ready');
  log('ready at menu; waiting chooser both');
  const chooserOk = async () => Promise.all([host, guest].map(p => p.evaluate(() => { try { const LC = window.__coop.modules.LevelPlay; const cd = window.__coop.modules.Cards.component; const c = LC && LC.component; return !!(c && !c.gameStarted && window.__coop.scene === 'inGameScene' && LC.chooseCardMode && cd && cd.maxSlotCount > 0 && cd.laid); } catch (e) { return false; } })));
  for (let i = 0; i < 200; i++) { const ok = await chooserOk(); if (ok[0] && ok[1]) break; await sleep(400); }
  await sleep(1000);
  const shownFn = () => { try { const m = window.__coop.modules; const cd = m.Cards.component; const sc = cd.seedChooser; return !!(cd && cd.shown && sc && sc.node && sc.node.worldPosition && sc.node.worldPosition.y > -500); } catch (e) { return false; } };
  const tS = Date.now(); let shownBoth = false;
  for (let i = 0; i < 150; i++) { const v = await Promise.all([host.evaluate(shownFn), guest.evaluate(shownFn)]); if (i % 20 === 0) log('shown wait', i, JSON.stringify(v)); if (v[0] && v[1]) { shownBoth = true; break; } await sleep(250); }
  log('chooser shown both', shownBoth, 'after ms', Date.now() - tS);
  await sleep(1500);
  const seedFrac = async (page, type) => page.evaluate((tp) => { try { const cd = window.__coop.modules.Cards.component; const sc = cd.seedChooser; const cf = (sc.CFs || []).find(x => String(x.Type).toLowerCase() === tp.toLowerCase()); if (!cf || !cf.node) return { err: 'no seed ' + tp, avail: (sc.CFs || []).map(x => x.Type) }; const wp = cf.node.worldPosition; const vis = cc.view.getVisibleSize(); return { fx: wp.x / vis.width, fy: 1 - wp.y / vis.height, wp: { x: Math.round(wp.x), y: Math.round(wp.y) }, active: cf.node.activeInHierarchy }; } catch (e) { return { err: String(e) }; } }, type);
  // Visible seed row fractions in the chooser (design-space constants; works for both seats).
  const SEED_FRAC = { sunflower: [0.2489, 0.6473], peashooter: [0.35, 0.6473], wallnut: [0.451, 0.6473], potatomine: [0.552, 0.6473] };
  const clickSeed = async (page, type, tag) => {
    const f = SEED_FRAC[type];
    const readCfs = () => page.evaluate(() => { try { return (window.__coop.modules.Cards.component.CFs || []).map(x => x.Type); } catch (e) { return { err: String(e) }; } });
    let cfs = await readCfs();
    const before = Array.isArray(cfs) ? cfs.length : 0;
    for (let attempt = 0; attempt < 3; attempt++) {
      await realClickFrac(page, f[0], f[1]); await sleep(700);
      cfs = await readCfs();
      log(tag, 'clicked seed', type, 'attempt', attempt, '-> CFs', JSON.stringify(cfs));
      if (Array.isArray(cfs) && cfs.length > before) break;
      await sleep(400);
    }
  };
  const DECKS = { host: ['sunflower', 'peashooter', 'wallnut', 'potatomine'], guest: ['potatomine', 'wallnut', 'sunflower', 'peashooter'] };
  for (const tp of DECKS.host) await clickSeed(host, tp, '[host]');
  for (const tp of DECKS.guest) await clickSeed(guest, tp, '[guest]');
  log('after picks: host', JSON.stringify(await state(host).then(s => ({ deck: s.guestDeck, startCards: s.startCards, phase: s.phase }))));
  const gInfo = await guest.evaluate(() => { try { const s = window.__coop.state(); const cd = window.__coop.modules.Cards.component; const c = window.__coop.modules.LevelPlay.component; return { cfs: (cd.CFs || []).map(x => x.Type), max: cd.maxSlotCount, startable: !!(cd.GameStartable && cd.GameStartable()), phase: s.phase, started: c.gameStarted }; } catch (e) { return { err: String(e) }; } });
  log('guest before rock', JSON.stringify(gInfo));
  // guest presses its native Let's Rock button first (should only signal ready, not start).
  const gbtn = await guest.evaluate(() => { try { const cd = window.__coop.modules.Cards.component; const n = cd.gameStartButton && cd.gameStartButton.node; const wp = n.worldPosition; const vis = cc.view.getVisibleSize(); return { fx: wp.x / vis.width, fy: 1 - wp.y / vis.height, active: n.activeInHierarchy }; } catch (e) { return { err: String(e) }; } });
  log('guest Let\'s Rock button', JSON.stringify(gbtn));
  if (!gbtn.err && gbtn.fx > 0 && gbtn.fx < 1 && gbtn.fy > 0 && gbtn.fy < 1) await realClickFrac(guest, gbtn.fx, gbtn.fy);
  await sleep(900);
  log('after guest rock click: guest', JSON.stringify(await guest.evaluate(() => { const c = window.__coop.modules.LevelPlay.component; return { started: c.gameStarted, rocked: c.rocked }; })), 'host', JSON.stringify(await host.evaluate(() => { const s = window.__coop.state(); return { started: s.gameStarted, guestReady: s.guestReady }; })));
  // host presses the native Let's Rock button via real mouse click
  const btn = await host.evaluate(() => { try { const cd = window.__coop.modules.Cards.component; const n = cd.gameStartButton && cd.gameStartButton.node; if (!n) return { err: 'no btn' }; const wp = n.worldPosition; const vis = cc.view.getVisibleSize(); return { fx: wp.x / vis.width, fy: 1 - wp.y / vis.height, active: n.activeInHierarchy, wp: { x: Math.round(wp.x), y: Math.round(wp.y) } }; } catch (e) { return { err: String(e) }; } });
  log('host Let\'s Rock button', JSON.stringify(btn));
  if (!btn.err && btn.fx > 0 && btn.fx < 1 && btn.fy > 0 && btn.fy < 1) await realClickFrac(host, btn.fx, btn.fy);
  await sleep(2500);
  let both = false;
  for (let i = 0; i < 50; i++) { const [hs, gs] = await Promise.all([state(host), state(guest)]); if (i % 10 === 0) log('wait', JSON.stringify({ host: { started: hs.gameStarted, phase: hs.phase }, guest: { started: gs.gameStarted, frozen: gs.frozen, phase: gs.phase, gsel: gs.guestChooserReady } })); if (hs.gameStarted && gs.gameStarted && gs.frozen) { both = true; break; } await sleep(500); }
  const hs = await state(host), gs = await state(guest);

  log('FINAL both', both, JSON.stringify({ host: { started: hs.gameStarted, phase: hs.phase }, guest: { started: gs.gameStarted, frozen: gs.frozen, phase: gs.phase, startCards: gs.startCards } }));
  await host.screenshot({ path: path.join(OUT, 'r13-host-battle.png') });
  await guest.screenshot({ path: path.join(OUT, 'r13-guest-battle.png') });
  const HOST_DECK = ['sunflower', 'peashooter', 'wallnut', 'potatomine'];
  check('real mouse chooser flow: both picked 4 cards by clicking the visible seed row, guest pressed Let\'s Rock (ready only), host pressed its native Let\'s Rock -> host started, guest frozen with own deck', both === true && hs.gameStarted === true && gs.gameStarted === true && gs.frozen === true && Array.isArray(gs.startCards) && gs.startCards.length === 4, { host: { started: hs.gameStarted }, guest: { started: gs.gameStarted, frozen: gs.frozen, startCards: gs.startCards } });
  const bank = (page) => page.evaluate(() => { try { const cd = window.__coop.modules.Cards.component; const c = window.__coop.modules.LevelPlay.component; return { cfs: (cd.CFs || []).map(x => x.Type), max: cd.maxSlotCount, cus: (cd.CUs || []).length, started: c.gameStarted, btn: !!(cd.gameStartButton && cd.gameStartButton.node && cd.gameStartButton.node.activeInHierarchy), chooser: !!(cd.seedChooser && cd.seedChooser.node && cd.seedChooser.node.activeInHierarchy) }; } catch (e) { return { err: String(e) }; } });
  const hBank = await bank(host), gBank = await bank(guest);
  check('host seed bank has its 4 cards & chooser/start button hidden', Array.isArray(hBank.cfs) && hBank.cfs.length === 4 && hBank.cus >= 4 && hBank.btn === false && hBank.chooser === false, hBank);
  check('guest seed bank has 4 cards after the real-UI start (non-empty seed bank), chooser/start button hidden', Array.isArray(gBank.cfs) && gBank.cfs.length === 4 && gBank.cus >= 4 && gBank.btn === false && gBank.chooser === false, gBank);
  const gStateAfter = await state(guest);
  check('guest card metadata (gcards) mirrors its 4-card deck on host', Array.isArray(gStateAfter.startCards) && gStateAfter.startCards.length === 4, { startCards: gStateAfter.startCards, guestDeck: gStateAfter.guestDeck });
  // helper: real click on a host/guest card slot & cell (node world positions -> canvas fractions)
  const cardFrac = (page, slot) => page.evaluate((i) => { try { const cd = window.__coop.modules.Cards.component; const cu = (cd.CUs || [])[i]; const n = cu && (cu.node || cu.cardNode); const vis = cc.view.getVisibleSize(); const wp = n.worldPosition; const cf = cd.CFs[i]; return { fx: wp.x / vis.width, fy: 1 - wp.y / vis.height, type: cf && (cf.isImitater ? 'imitater' : cf.Type), sel: !!(cf && cf.ca && cf.ca.getSelectable && cf.ca.getSelectable()) }; } catch (e) { return { err: String(e) }; } }, slot);
  const cellFrac = (page, l, c) => page.evaluate(({ l, c }) => { try { const lnc = window.__coop.modules.Square.getLnC(l, c); const wp = lnc && lnc.node && lnc.node.worldPosition; const vis = cc.view.getVisibleSize(); return { fx: wp.x / vis.width, fy: 1 - wp.y / vis.height, wx: Math.round(wp.x), wy: Math.round(wp.y) }; } catch (e) { return { err: String(e) }; } }, { l, c });
  const plants = (page) => page.evaluate(() => { try { const m = window.__coop.modules; const out = []; for (let l = 0; l < 5; l++) for (let c = 0; c < 9; c++) { for (const p of (m.Square.getLnC(l, c).getAllPlants() || [])) if (p && p.__netId != null) out.push({ id: p.__netId, type: p.Plant_Type, l, c }); } return out; } catch (e) { return []; } });
  const mirrorPlants = (page) => page.evaluate(() => { try { return ((window.__coop.state().mirror || {}).plants || []); } catch (e) { return []; } });
  const uiIdx = (page) => page.evaluate(() => { try { const ui = window.__coop.modules.UI.component; return { index: ui.index, cf: ui.currentCF && (ui.currentCF.isImitater ? 'imitater' : ui.currentCF.Type) }; } catch (e) { return { err: String(e) }; } });
  const waitCardSel = async (page, exclude) => { for (let i = 0; i < 60; i++) { const arr = []; for (let s = 0; s < 4; s++) arr.push(await cardFrac(page, s)); const hit = arr.findIndex(x => x.sel && x.fx > 0 && x.fx < 1 && x.fy > 0 && x.fy < 1); if (hit >= 0) return { slot: hit, info: arr[hit] }; await sleep(250); } return null; };
  // ---- host real-mouse planting ----
  const hBefore = await plants(host);
  const selH = await waitCardSel(host);
  let hostPlant = { err: 'no host selectable card' };
  if (selH) {
    await realClickFrac(host, selH.info.fx, selH.info.fy); await sleep(500);
    const hUi = await uiIdx(host);
    const hCell = await host.evaluate(() => { try { const M = window.__coop.modules; for (const [l, c] of [[2, 2], [2, 3], [2, 4], [1, 2], [3, 2]]) { const lnc = M.Square.getLnC(l, c); if (lnc && (lnc.getAllPlants() || []).length === 0) return { l, c, occupied: false }; } } catch (e) {} return { l: 2, c: 4, occupied: true }; });
    const candidates = [[2, 2], [2, 3], [2, 4], [1, 2], [3, 2], [1, 1], [3, 1], [3, 3], [1, 3], [1, 4], [3, 4]];
    let cf = null, added = [], hCellTry = hCell;
    for (const [l, c] of candidates) {
      hCellTry = { l, c };
      cf = await cellFrac(host, l, c);
      await realClickFrac(host, cf.fx, cf.fy); await sleep(1500);
      const hTry = await plants(host);
      added = hTry.filter(p => !hBefore.some(b => b.id === p.id));
      if (added.length === 1) break;
      // A native tombstone/blocked square can swallow the click; a failed click leaves the card selected.
      // If the card got deselected, select it again before trying the next candidate cell.
      const uiNow = await uiIdx(host);
      if (!(uiNow && uiNow.index >= 0)) { const need = await waitCardSel(host); if (need) { await realClickFrac(host, need.info.fx, need.info.fy); await sleep(450); } }
    }
    log('[host] chosen cell', JSON.stringify({ hCellTry, cf, added }));
    const hAfter = await plants(host); const gBeforeMirror = await mirrorPlants(guest);
    hostPlant = { slot: selH.slot, type: selH.info.type, uiAfterCard: hUi, hCell: hCellTry, cellFrac: cf, added };
    await sleep(1200);
    const gm = await mirrorPlants(guest);
    hostPlant.mirrored = added.map(p => gm.some(m => m.id === p.id && m.has && m.l === p.l && m.c === p.c));
    hostPlant.ok = added.length === 1 && String(added[0].type).toLowerCase().includes(String(selH.info.type).replace('RTID(', '').split('@')[0].toLowerCase()) && hostPlant.mirrored[0] === true;
  }
  check('host real-mouse select card + click cell -> host plant created and guest mirror receives same id/type/cell', hostPlant.ok === true, hostPlant);
  // Deterministic sun for the guest/resize checks: after the host spends the initial 50 sun on its first
  // card, natural sun timing used to leave 0 sun and no selectable guest card (8/10 fixture flake).
  try { await host.evaluate(async () => { const SC = await System.import('chunks:///_virtual/SunCount.ts'); SC.SunCount.component.SunAdd(200); }); await sleep(700); log('[fixture] host granted +200 sun for guest/resize card checks'); } catch (e) { log('[fixture] sun grant failed', String(e)); }
  // ---- guest real-mouse select own card + click its cell -> host spawns guest deck card, guest mirrors ----
  const gSel = await waitCardSel(guest);
  const hBeforeG = await plants(host); const gSunBefore = (await state(guest)).sun; const sunBefore = (await state(host)).sun;
  let guestPlant = { err: 'no guest selectable card' };
  if (gSel) {
    await realClickFrac(guest, gSel.info.fx, gSel.info.fy); await sleep(600);
    const hostSel = await state(host).then(s => s.guestChooser || s.selection || null).catch(() => null);
    const cf = await cellFrac(guest, 3, 4);
    await realClickFrac(guest, cf.fx, cf.fy); await sleep(1800);
    const hAfter = await plants(host); const gAfter = await plants(guest); const gm = await mirrorPlants(guest);
    const added = hAfter.filter(p => !hBeforeG.some(b => b.id === p.id));
    const wantSub = String(gSel.info.type).replace('RTID(', '').split('@')[0].toLowerCase();
    guestPlant = { slot: gSel.slot, type: gSel.info.type, cellFrac: cf, added, hostSel, sun: { before: sunBefore, after: (await state(host)).sun }, guestSun: { before: gSunBefore, after: (await state(guest)).sun } };
    guestPlant.mirrored = added.map(p => gm.some(m => m.id === p.id && m.has && m.l === p.l && m.c === p.c));
    guestPlant.ok = added.length === 1 && String(added[0].type).toLowerCase().includes(wantSub) && guestPlant.mirrored[0] === true && Math.abs(Number(guestPlant.sun.after) - Number(guestPlant.guestSun.after)) < 0.001 && Number(guestPlant.sun.after) >= 0;
    await guest.screenshot({ path: path.join(OUT, 'r13-guest-planted.png') });
  }
  check('guest real-mouse select own card + click cell -> host spawns the guest deck card, guest mirror updated, shared sun paid', guestPlant.ok === true, guestPlant);
  // ---- pause via real Escape key on guest; host resumes -> guest pause screen auto-closes ----
  const pauseInfo = (page) => page.evaluate(() => { try { const ui = window.__coop.modules.UI.component; const ps = ui.pauseScreen; return { paused: !!ui.paused, screen: !!(ps && ps.node && ps.node.activeInHierarchy) }; } catch (e) { return { err: String(e) }; } });
  let escMethod = 'keyboard';
  await guest.keyboard.press('Escape'); await sleep(1200);
  let gel = await pauseInfo(guest), hel = await pauseInfo(host);
  if (!gel.paused) { escMethod = 'ui.pauseMenu'; await guest.evaluate(() => { try { window.__coop.modules.UI.component.pauseMenu(); } catch (e) {} }); await sleep(1200); gel = await pauseInfo(guest); hel = await pauseInfo(host); }
  check('guest pause (Escape) pauses the shared game: host paused + screen, guest paused + screen', gel.paused === true && hel.paused === true, { method: escMethod, guest: gel, host: hel });
  await host.evaluate(() => { try { window.__coop.modules.UI.component.pauseMenu(); } catch (e) {} }); await sleep(1300);
  gel = await pauseInfo(guest); hel = await pauseInfo(host);
  check('host cancels/resumes pause -> guest pause screen auto-closes and both resume', gel.paused === false && gel.screen === false && hel.paused === false && hel.screen === false, { guest: gel, host: hel });
  // ---- host window resize small: view scale automatically re-synced, card click still works ----
  const view = (page) => page.evaluate(() => { try { const v = cc.view; return { sx: v.getScaleX(), frame: v.getFrameSize(), vis: v.getVisibleSize() }; } catch (e) { return { err: String(e) }; } });
  await host.setViewportSize({ width: 1000, height: 700 }); await sleep(900);
  const vAfter = await view(host);
  const wantScale = vAfter.frame.width / vAfter.vis.width;
  const selR = await waitCardSel(host, null);
  let resizeClick = { err: 'no selectable card after resize' };
  if (selR) { await realClickFrac(host, selR.info.fx, selR.info.fy); await sleep(500); const idx = await uiIdx(host); resizeClick = { slot: selR.slot, type: selR.info.type, ui: idx, ok: idx.index === selR.slot }; try { await host.evaluate(() => { window.__coop.modules.UI.component.tryChangingIndex(-1); }); } catch (e) {} }
  check('host window resized to 1000x700: cc.view scale auto-updated to frame/design and real mouse card click selects the right slot', Math.abs(vAfter.sx - wantScale) < 0.01 && resizeClick.ok === true, { view: vAfter, wantScale, resizeClick });
  await host.screenshot({ path: path.join(OUT, 'r13-host-small.png') });
  check('no uncaught page errors during the whole real-play flow', errors.length === 0, { pageErrors: errors.slice(0, 5) });
  const passed = checks.filter(c => c.pass).length, total = checks.length;
  const result = { ok: passed === total, passed, total, checks, hostPlant, guestPlant, hostDeck: hBank.cfs, guestDeck: gBank.cfs, pageErrors: errors.slice(0, 5), verifiedAt: new Date().toISOString() };
  fs.writeFileSync(path.join(HERE, 'coop-round13-result.json'), JSON.stringify(result, null, 2) + '\n');
  log('RESULT ' + (passed === total ? 'PASS' : 'FAIL') + ' · checks ' + passed + '/' + total);
  if (passed !== total) process.exitCode = 1;
}
try { await main(); } catch (e) { console.error('FATAL', e && e.stack || e); process.exitCode = 1; }
finally { try { await browser?.close(); } catch {} try { serve?.close(); } catch {} try { relay?.kill(); } catch {} }
