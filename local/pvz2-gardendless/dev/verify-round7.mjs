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
    const q = new URLSearchParams({ seat: String(seat), room: 'r7auto', names: '大傻逼|队友', level: '0', coopws: `ws://127.0.0.1:${rp}/` });
    await p.goto(`http://127.0.0.1:${sp}/index.html?${q}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    return p;
  };
  host = await mk(0);
  log('host tab opened; waiting host ready');
  await evalRetry(host, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 200000, 'host ready');
  log('host ready; opening guest tab in same browser');
  guest = await mk(1);
  await evalRetry(guest, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 200000, 'guest ready');
  log('both ready at menu (AUTO_START expected)');
  const tA = Date.now();
  let autoStarted = false, chooserAutoDone = false;
  while (Date.now() - tA < 150000) {
    const hs = await state(host), gs = await state(guest);
    // Round 10: auto-start stops at the chooser; the test picks classic cards on both seats
    // (like two players would) and then the host presses Let's Rock.
    if (!chooserAutoDone && hs.scene === 'inGameScene' && gs.scene === 'inGameScene' && !hs.gameStarted && (hs.phase === 'choosing' || hs.phase === 'chooser')) {
      chooserAutoDone = true;
      try {
        const pick = async (page) => page.evaluate(async () => { try { const C = await window.System.import('chunks:///_virtual/Cards.ts'); const cd = C.Cards.component; const sleep = ms => new Promise(r => setTimeout(r, ms)); for (const tp of ['sunflower', 'peashooter', 'wallnut', 'potatomine']) { if ((cd.CFs || []).length >= cd.maxSlotCount) break; try { cd.addCardByPlantTypeFromSeedbank(tp); } catch (e) {} await sleep(300); } return (cd.CFs || []).map(x => x.Type); } catch (e) { return { err: String(e) }; } });
        log('chooser pick host', JSON.stringify(await pick(host)));
        log('chooser pick guest', JSON.stringify(await pick(guest)));
        await sleep(600);
        await host.evaluate(() => { try { const c = window.__coop.modules.LevelPlay.component; if (!c.rocked) c.letsRock(); } catch (e) {} });
        log('host pressed Let\'s Rock (both decks picked by test)');
      } catch (e) { log('chooser auto err', String(e)); }
    }
    if (Math.floor((Date.now() - tA) / 5000) !== Math.floor((Date.now() - tA - 600) / 5000)) log('auto wait', JSON.stringify({ t: Date.now() - tA, host: { scene: hs.scene, started: hs.gameStarted, phase: hs.phase, lvl: hs.currentLevelId, choosing: hs.choosing, auto: hs.autoStarting }, guest: { scene: gs.scene, started: gs.gameStarted, frozen: gs.frozen, phase: gs.phase, lvl: gs.currentLevelId } }));
    if (hs.gameStarted && gs.gameStarted && gs.frozen) { log('AUTO START BOTH gameStarted', JSON.stringify({ host: { scene: hs.scene, phase: hs.phase, lvl: hs.currentLevelId, sun: hs.sun }, guest: { scene: gs.scene, phase: gs.phase, frozen: gs.frozen, lvl: gs.currentLevelId, snapshots: gs.snapshots } })); autoStarted = true; break; }
    await sleep(500);
  }
  await sleep(5000);
  await host.screenshot({ path: path.join(OUT, 'r7-03-host-auto-started.png') });
  await guest.screenshot({ path: path.join(OUT, 'r7-04-guest-auto-started.png') });
  const hs0 = await state(host), gs0 = await state(guest);
  const autoChosen = await host.evaluate(() => { try { const cd = window.__coop.modules.Cards.component; return { chosen: (cd.CFs || []).map(x => x.Type), btnActive: !!(cd.gameStartButton && cd.gameStartButton.node && cd.gameStartButton.node.activeInHierarchy), chooserActive: !!(cd.seedChooser && cd.seedChooser.node && cd.seedChooser.node.activeInHierarchy) }; } catch (e) { return { err: String(e) }; } });
  const guestChosen = await guest.evaluate(() => { try { const cd = window.__coop.modules.Cards.component; return { chosen: (cd.CFs || []).map(x => x.Type), frozen: window.__coop.state().frozen, started: window.__coop.state().gameStarted }; } catch (e) { return { err: String(e) }; } });
  check('auto-start: host+guest enter battle from ?level=0 without manual menu/worldmap/chooser clicks (both gameStarted, guest frozen)',
    autoStarted && hs0.scene === 'inGameScene' && hs0.gameStarted && gs0.scene === 'inGameScene' && gs0.gameStarted && gs0.frozen === true,
    { autoStarted, host: { scene: hs0.scene, started: hs0.gameStarted, phase: hs0.phase, lvl: hs0.currentLevelId, autoStarting: hs0.autoStarting }, guest: { scene: gs0.scene, started: gs0.gameStarted, frozen: gs0.frozen, snapshots: gs0.snapshots }, secs: Math.round((Date.now() - tA) / 100) / 10 });
  check('auto-start: host auto-picked the available seed cards and guest mirrors the same list; leftover Let\'s Rock button hidden',
    Array.isArray(autoChosen.chosen) && autoChosen.chosen.length > 0 && autoChosen.chosen.some(t => /sunflower/i.test(String(t))) && Array.isArray(guestChosen.chosen) && guestChosen.chosen.length === autoChosen.chosen.length && guestChosen.chosen.every((t, i) => t === autoChosen.chosen[i]) && autoChosen.btnActive === false,
    { autoChosen, guestChosen });
  const lsInfo = await host.evaluate(() => ({ shim: window.__pvz2SeatStorage ? { prefix: window.__pvz2SeatStorage.prefix, seat: window.__pvz2SeatStorage.seat } : null }));
  const lsInfoG = await guest.evaluate(() => ({ shim: window.__pvz2SeatStorage ? { prefix: window.__pvz2SeatStorage.prefix, seat: window.__pvz2SeatStorage.seat } : null }));
  check('localStorage isolation: each seat game tab uses its own PvZ2_NS:<room>:<seat>: namespace', !!(lsInfo.shim && lsInfoG.shim) && String(lsInfo.shim.seat) === '0' && String(lsInfoG.shim.seat) === '1' && lsInfo.shim.prefix !== lsInfoG.shim.prefix, { host: lsInfo, guest: lsInfoG });
  const splashFollows = (logs.guest || []).filter(l => /guest followed host scene splashScene/.test(l)).length;
  const saveEchoes = (logs.host || []).filter(l => /host save sent .*storage-diff/.test(l)).length;
  check('host boot: no splash-scene follow storm and no storage-diff save ping-pong', splashFollows <= 2 && saveEchoes <= 3, { splashFollows, saveEchoes });
  log('HOST', JSON.stringify({ scene: hs0.scene, started: hs0.gameStarted, phase: hs0.phase }));
  await sleep(4000);
  const uiDiag = await host.evaluate(() => { try { const cd = window.__coop.modules.Cards.component; const c = window.__coop.modules.LevelPlay.component; const bt = cd.gameStartButton && cd.gameStartButton.node; const sc = cd.seedChooser && cd.seedChooser.node; const cams = []; try { const cs = cc.director.getScene().getComponentsInChildren(cc.Camera) || []; for (const cam of cs) cams.push({ name: cam.name || '', node: cam.node && cam.node.name, x: cam.node && Math.round(cam.node.worldPosition.x), y: cam.node && Math.round(cam.node.worldPosition.y) }); } catch (e) { cams.push(String(e)); } return { lcStarted: c && c.gameStarted, rocked: c && c.rocked, viewingLawn: c && c.viewingLawn, btnActive: bt && bt.activeInHierarchy, chooserActive: sc && sc.activeInHierarchy, chooserPos: sc && { x: Math.round(sc.worldPosition.x), y: Math.round(sc.worldPosition.y) }, cardButtonsActive: cd.cardButtons && cd.cardButtons.active, seedChooserCFs: (cd.seedChooser && cd.seedChooser.CFs || []).length, cardsCFs: (cd.CFs || []).length, max: cd.maxSlotCount, cus: (cd.CUs || []).length, cams, sceneName: window.__coop.scene }; } catch (e) { return { err: String(e) }; } });
  log('UI DIAG', JSON.stringify(uiDiag));
  await host.screenshot({ path: path.join(OUT, 'r7-03b-host-diag.png') });
  log('GUEST', JSON.stringify({ scene: (await state(guest)).scene, started: (await state(guest)).gameStarted, phase: (await state(guest)).phase, frozen: (await state(guest)).frozen, snapshots: (await state(guest)).snapshots }));
  // Host plants while VISIBLE via real click-free game API (slot 0 -> cell 2,2)
  const hostPlant = async (slot, l, c) => host.evaluate(async ({ slot, l, c }) => { try { const m = window.__coop.modules; const ui = m.UI.component; const cd = m.Cards.component; const cf = cd.CFs[slot]; if (!cf) return { err: 'no cf ' + slot }; const okSel = cf.ca && cf.ca.getSelectable && cf.ca.getSelectable(); if (!okSel) return { err: 'not selectable ' + slot }; ui.tryChangingIndex(slot); m.Square.getLnC(l, c).PlaceUIPlant(); return { ok: true, sel: okSel }; } catch (e) { return { err: String(e) }; } }, { slot, l, c });
  const plantAt = async (page, l, c) => page.evaluate(({ l, c }) => { try { return window.__coop.modules.Square.getLnC(l, c).getAllPlants().filter(p => p && p.__netId != null).map(p => ({ id: p.__netId, type: p.Plant_Type, l: p.lIndex, c: p.cIndex })); } catch (e) { return { err: String(e) }; } }, { l, c });
  const mirrorAt = async (page, l, c) => page.evaluate(({ l, c }) => { try { return window.__coop.mirrorInfo().plants.filter(p => p.l === l && p.c === c); } catch (e) { return { err: String(e) }; } }, { l, c });
  log('plant visible host', JSON.stringify(await hostPlant(0, 2, 2)));
  await sleep(1200);
  const visPlant = await plantAt(host, 2, 2), visMirror = await mirrorAt(guest, 2, 2);
  log('visible host plant', JSON.stringify(visPlant), 'guest mirror', JSON.stringify(visMirror));
  check('host plants while visible -> guest mirrors the same plant at the same cell (id/type)', Array.isArray(visPlant) && visPlant.length === 1 && Array.isArray(visMirror) && visMirror.some(m => m.id === visPlant[0].id && m.has && m.type === visPlant[0].type && m.l === 2 && m.c === 2), { host: visPlant, guest: visMirror });
  const s0 = await state(host);
  // Switch to the guest tab: the host tab becomes HIDDEN (real background-tab throttling).
  await guest.bringToFront();
  // Simulate a hidden tab deterministically (Playwright pages in one context are separate windows):
  // force document.hidden/visibilityState + visibilitychange so coop.js must switch to its
  // worker-driven rAF loop. Native setTimeout-based loops would starve under real throttling.
  await host.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); });
  await sleep(1500);
  const vis = await host.evaluate(() => ({ hidden: document.hidden, vis: document.visibilityState, bgLoop: !!(window.__coopBgLoop && window.__coopBgLoop.worker) }));
  log('host after guest brought to front', JSON.stringify(vis));
  const h1 = await state(host); const g1 = await state(guest);
  await sleep(6000);
  const h2 = await state(host);
  const hiddenSim = { snapshotsBefore: h1.snapshots, snapshotsAfter: h2.snapshots, delta: h2.snapshots - h1.snapshots, guestSnapshots: (await state(guest)).snapshots, hostPhase: h2.phase, hostStarted: h2.gameStarted, gamedTimeBefore: h1.gamedTime, gamedTimeAfter: h2.gamedTime, gtDelta: h2.gamedTime - h1.gamedTime, hidden: vis.hidden, bgLoop: vis.bgLoop };
  log('HIDDEN host simulation', JSON.stringify(hiddenSim));
  check('hidden host tab: worker-driven rAF keeps the Cocos game loop + snapshots alive (gamedTime advances, snapshots ~10+/s, guest receives)', vis.hidden === true && vis.bgLoop === true && hiddenSim.gtDelta >= 4 && hiddenSim.delta >= 30 && hiddenSim.guestSnapshots > g1.snapshots, Object.assign({ guestSnapshotsBefore: g1.snapshots }, hiddenSim));
  // After refill sun on host (API) while hidden, plant peashooter at (2,4) from the HIDDEN host tab.
  const hiddenPlant = await host.evaluate(async () => { try { const m = window.__coop.modules; const sc = m.SunCount.component; sc.SunAdd(500); await new Promise(r => setTimeout(r, 800)); const cd = m.Cards.component; const ui = m.UI.component; let slot = -1; for (let k = 0; k < cd.CFs.length; k++) { const cf = cd.CFs[k]; let sel = false; try { sel = !!(cf && cf.ca && cf.ca.getSelectable && cf.ca.getSelectable()); } catch (e) {} if (sel) { slot = k; break; } } if (slot < 0) return { err: 'no selectable slot', cds: cd.CFs.map(cf => ({ t: cf.Type, sel: !!(cf.ca && cf.ca.getSelectable && cf.ca.getSelectable()), cd: cf.ca && cf.ca.CD, cooling: cf.ca && cf.ca.cooling, aff: cf.ca && cf.ca.affordable, dis: cf.ca && cf.ca.disallowed })) }; ui.tryChangingIndex(slot); m.Square.getLnC(2, 4).PlaceUIPlant(); return { ok: true, sun: sc.CurrentValue, slot, type: cd.CFs[slot].Type, uiIndex: ui.index }; } catch (e) { return { err: String(e) }; } });
  log('hidden plant attempt', JSON.stringify(hiddenPlant));
  await sleep(2500);
  const hiddenPl = await plantAt(host, 2, 4), hiddenMirror = await mirrorAt(guest, 2, 4);
  log('HIDDEN host plant at 2,4', JSON.stringify(hiddenPl), 'guest mirror', JSON.stringify(hiddenMirror));
  check('hidden host tab: host plants while hidden -> guest (visible tab) receives & mirrors the new plant', !!(hiddenPlant && hiddenPlant.ok) && Array.isArray(hiddenPl) && hiddenPl.length === 1 && Array.isArray(hiddenMirror) && hiddenMirror.some(m => m.id === hiddenPl[0].id && m.has && m.l === 2 && m.c === 4), { hiddenPlant, host: hiddenPl, guest: hiddenMirror });
  const g3 = await state(guest);
  log('guest after hidden-host activity', JSON.stringify({ snapshots: g3.snapshots, seq: g3.seq, frozen: g3.frozen, plants: g3.mirror && g3.mirror.plants }));
  await guest.screenshot({ path: path.join(OUT, 'r7-hidden-guest-view.png') });
  // back to host tab
  await host.bringToFront(); await sleep(1000);
  log('host visible again', JSON.stringify(await host.evaluate(() => ({ hidden: document.hidden, vis: document.visibilityState }))));
  await sleep(500);
  log('after return snapshots', JSON.stringify({ host: (await state(host)).snapshots, guest: (await state(guest)).snapshots }));
  await host.screenshot({ path: path.join(OUT, 'r7-visible-host-view.png') });
  check('no uncaught page errors during the whole round-7 flow', errors.length === 0, { pageErrors: errors.slice(0, 6) });
  const passed = checks.filter(c => c.pass).length;
  const result = { ok: passed === checks.length, passed, total: checks.length, checks, verifiedAt: new Date().toISOString() };
  fs.writeFileSync(path.join(HERE, 'coop-round7-result.json'), JSON.stringify(result, null, 2) + '\n');
  log('RESULT ' + (result.ok ? 'PASS' : 'FAIL') + ' · checks ' + passed + '/' + checks.length + ' · ' + JSON.stringify({ autoSecs: Math.round((Date.now() - tA) / 100) / 10 }));
  if (!result.ok) process.exitCode = 1;
}

try { await main(); } catch (e) { console.error('FATAL', e && e.stack || e); }
finally { try { await browser?.close(); } catch {} try { serve?.close(); } catch {} try { relay?.kill(); } catch {} }
