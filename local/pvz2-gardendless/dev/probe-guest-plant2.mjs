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
    const q = new URLSearchParams({ seat: String(seat), room: 'r7plant2', names: '大傻逼|队友', level: '0', coopws: `ws://127.0.0.1:${rp}/` });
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
  let autoStarted = false;
  while (Date.now() - tA < 150000) {
    const hs = await state(host), gs = await state(guest);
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
  // ---- GUEST PLANTING repro (auto-start flow, real mouse clicks on guest) ----
  await sleep(2500);
  await host.evaluate(() => { try { window.__coop.modules.SunCount.component.SunAdd(2000); } catch (e) {} });
  await sleep(1200);
  const findSel = async (page) => page.evaluate(() => { try { const c = window.__coop.modules.Cards.component; return (c.CFs || []).map((cf, i) => ({ i, type: cf.Type, sel: !!(cf.ca && cf.ca.getSelectable && cf.ca.getSelectable()), cooling: !!(cf.ca && cf.ca.cooling), aff: !!(cf.ca && cf.ca.affordable), dis: cf.ca && cf.ca.disallowed, cd: cf.ca && cf.ca.CD })); } catch (e) { return { err: String(e) }; } });
  const hostSel = await findSel(host), guestSel = await findSel(guest);
  log('selectable host', JSON.stringify(hostSel)); log('selectable guest', JSON.stringify(guestSel));
  const cardFrac = async (page, idx) => page.evaluate((i) => { try { const c = window.__coop.modules.Cards.component; const cu = (c.CUs || [])[i]; const n = cu && (cu.node || cu.cardNode); if (!n) return { err: 'no card node' }; const wp = n.worldPosition; const vis = cc.view.getVisibleSize(); return { fx: wp.x / vis.width, fy: 1 - wp.y / vis.height, idx: i }; } catch (e) { return { err: String(e) }; } }, idx);
  const cellFrac = async (page, l, c) => page.evaluate(({ l, c }) => { try { const m = window.__coop.modules; const p = m.Square.getSquareWorldPosition(l, c, 0.5, 0.5); const vis = cc.view.getVisibleSize(); return { fx: p.x / vis.width, fy: 1 - p.y / vis.height, x: p.x, y: p.y }; } catch (e) { return { err: String(e) }; } }, { l, c });
  const allPlants = async (page) => page.evaluate(() => { try { const m = window.__coop.modules; const out = []; for (let l = 0; l < 5; l++) for (let c = 0; c < 9; c++) { const ps = m.Square.getLnC(l, c).getAllPlants().filter(p => p && p.__netId != null); for (const p of ps) out.push({ id: p.__netId, type: p.Plant_Type, l, c }); } return out; } catch (e) { return { err: String(e) }; } });
  const hostPlantApi = async (slot, l, c) => host.evaluate(async ({ slot, l, c }) => { try { const m = window.__coop.modules; const ui = m.UI.component; const cd = m.Cards.component; const cf = cd.CFs[slot]; if (!cf) return { err: 'no cf' }; let sel = false; try { sel = !!(cf.ca && cf.ca.getSelectable && cf.ca.getSelectable()); } catch (e) {} if (!sel) return { err: 'host card not selectable', slot, type: cf.Type, cooling: cf.ca && cf.ca.cooling, aff: cf.ca && cf.ca.affordable }; ui.tryChangingIndex(slot); m.Square.getLnC(l, c).PlaceUIPlant(); return { ok: true, type: cf.Type }; } catch (e) { return { err: String(e) }; } }, { slot, l, c });
  log('host plants slot0', JSON.stringify(await hostPlantApi(0, 1, 0))); await sleep(1400);
  log('host plants slot1', JSON.stringify(await hostPlantApi(1, 1, 1))); await sleep(1400);
  log('after host plants: sel host', JSON.stringify(await findSel(host)));
  log('after host plants: sel guest', JSON.stringify(await findSel(guest)));
  log('sun now', JSON.stringify({ host: (await state(host)).sun, guest: (await state(guest)).sun }));
  log('intents after host plants', JSON.stringify(await host.evaluate(() => (window.__coop.intents || []).slice(-4).map(r => ({ seq: r.seq, kind: r.kind, ok: !!r.ok, index: r.index, err: r.err })))));
  const clickCard = async (idx) => { const cp = await cardFrac(guest, idx); if (cp && !cp.err) await realClickFrac(guest, cp.fx, cp.fy); await sleep(700); };
  const clickCell = async (l, c) => { const cf = await cellFrac(guest, l, c); if (cf && !cf.err) await realClickFrac(guest, cf.fx, cf.fy); await sleep(1800); };
  const snapSel = async () => ({ hostSel: await host.evaluate(() => window.__coop.state().selection), guestUi: await guest.evaluate(() => { try { const ui = window.__coop.modules.UI.component; return { index: ui.index, cf: ui.currentCF && ui.currentCF.Type }; } catch (e) { return { err: String(e) }; } }), intents: await host.evaluate(() => (window.__coop.intents || []).slice(-4).map(r => ({ seq: r.seq, kind: r.kind, ok: !!r.ok, index: r.index, l: r.l, c: r.c, err: r.err }))) });
  const okSlot = (sel) => { const arr = sel.find(x => x.sel && x.type && /wallnut/i.test(String(x.type))) || sel.find(x => x.sel); return arr ? arr.i : -1; };
  const hsNow = await findSel(host); const gsNow = await findSel(guest);
  const wallIdx = okSlot(hsNow);
  log('guest tries wallnut/selectable slot', wallIdx);
  await clickCard(wallIdx);
  log('after guest click selectable card', JSON.stringify(await snapSel()));
  await clickCell(2, 4);
  log('AFTER GUEST PLANT (selectable card) host plants', JSON.stringify(await allPlants(host)));
  log('hostIntents', JSON.stringify(await host.evaluate(() => (window.__coop.intents || []).slice(-6).map(r => ({ seq: r.seq, kind: r.kind, ok: !!r.ok, index: r.index, l: r.l, c: r.c, err: r.err })))));
  log('guest mirror', JSON.stringify((await state(guest)).mirror));
  // Now guest clicks a COOLING card (0) then a cell
  await clickCard(0);
  log('after guest click cooling card0', JSON.stringify(await snapSel()));
  await clickCell(2, 6);
  log('AFTER GUEST PLANT (cooling card) host plants', JSON.stringify(await allPlants(host)));
  log('hostIntents2', JSON.stringify(await host.evaluate(() => (window.__coop.intents || []).slice(-6).map(r => ({ seq: r.seq, kind: r.kind, ok: !!r.ok, index: r.index, l: r.l, c: r.c, err: r.err })))));
  // Host holds a card in hand, guest tries to plant a selectable card
  await sleep(1200);
  const hsNow2 = await findSel(host);
  const selIdx = okSlot(hsNow2);
  log('host holds card', selIdx, 'guest tries slot', selIdx);
  await host.evaluate((i) => { try { window.__coop.modules.UI.component.tryChangingIndex(i); } catch (e) {} }, selIdx);
  await sleep(400);
  await clickCard(selIdx);
  await clickCell(2, 8);
  log('AFTER GUEST PLANT (host holding card) host plants', JSON.stringify(await allPlants(host)));
  log('hostIntents3', JSON.stringify(await host.evaluate(() => (window.__coop.intents || []).slice(-6).map(r => ({ seq: r.seq, kind: r.kind, ok: !!r.ok, index: r.index, l: r.l, c: r.c, err: r.err })))));
  log('host ui after', JSON.stringify(await host.evaluate(() => { const ui = window.__coop.modules.UI.component; return { index: ui.index, cf: ui.currentCF && ui.currentCF.Type }; })));
  await host.screenshot({ path: path.join(OUT, 'probe-plant-host.png') });
  await guest.screenshot({ path: path.join(OUT, 'probe-plant-guest.png') });
}

try { await main(); } catch (e) { console.error('FATAL', e && e.stack || e); }
finally { try { await browser?.close(); } catch {} try { serve?.close(); } catch {} try { relay?.kill(); } catch {} }
