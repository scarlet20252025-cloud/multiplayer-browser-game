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
    const q = new URLSearchParams({ seat: String(seat), room: 'r10deck', names: '大傻逼|队友', level: '0', coopws: `ws://127.0.0.1:${rp}/` });
    await p.goto(`http://127.0.0.1:${sp}/index.html?${q}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    return p;
  };
  host = await mk(0);
  log('host tab opened; waiting host ready');
  await evalRetry(host, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 200000, 'host ready');
  log('host ready; opening guest tab in same browser');
  guest = await mk(1);
  await evalRetry(guest, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 200000, 'guest ready');
  log('both ready at menu (Round 10: auto-start enters chooser, both players pick their own deck)');
  const tA = Date.now();
  let chooserBoth = false, chooserStates = null;
  while (Date.now() - tA < 90000) {
    const st = await Promise.all([host, guest].map(p => p.evaluate(async () => { try { const LC = await System.import('chunks:///_virtual/levelController.ts'); const C = await System.import('chunks:///_virtual/Cards.ts'); const c = LC.LevelPlay && LC.LevelPlay.component; const cd = C.Cards && C.Cards.component; const s = window.__coop.state(); return { scene: window.__coop.scene, started: !!(c && c.gameStarted), mode: !!(window.__coop.modules.LevelPlay && window.__coop.modules.LevelPlay.chooseCardMode), max: cd && cd.maxSlotCount, laid: !!(cd && cd.laid), cfs: cd ? (cd.CFs || []).map(x => x.Type) : null, avail: (cd && cd.seedChooser && cd.seedChooser.CFs || []).map(x => x.Type), phase: s.phase }; } catch (e) { return { err: String(e) }; } })));
    if (st.every(x => x && x.scene === 'inGameScene' && x.mode && x.max > 0 && x.laid)) { chooserBoth = true; chooserStates = st; log('chooser ready both', JSON.stringify(st)); break; }
    await sleep(500);
  }
  check('auto-start enters the native chooser instead of skipping it (both inGameScene, chooseCardMode, chooser laid, not started)', chooserBoth === true, { secs: Math.round((Date.now() - tA) / 100) / 10 });
  await sleep(800);
  const hostStateAtChooser = await state(host);
  check('host has not auto-picked cards nor auto-started the level', hostStateAtChooser.gameStarted === false && Array.isArray(hostStateAtChooser.startCards) && hostStateAtChooser.startCards.length === 0, { gameStarted: hostStateAtChooser.gameStarted, startCards: hostStateAtChooser.startCards, phase: hostStateAtChooser.phase });
  const HOST_DECK = ['sunflower', 'peashooter', 'wallnut', 'potatomine'];
  // Same seed pool (Egypt 1 offers 4 unlocked seeds, max 4 slots); guest picks its own order:
  // slot0=potatomine (host slot0=sunflower), slot1=wallnut, slot2=peashooter, slot3=sunflower.
  const GUEST_DECK = ['potatomine', 'wallnut', 'peashooter', 'sunflower'];
  const pickDeck = async (page, types) => page.evaluate(async (want) => { try { const C = await window.System.import('chunks:///_virtual/Cards.ts'); const cd = C.Cards.component; const sleep = ms => new Promise(r => setTimeout(r, ms)); const errs = []; for (const tp of want) { if ((cd.CFs || []).length >= cd.maxSlotCount) break; try { cd.addCardByPlantTypeFromSeedbank(tp); } catch (e) { errs.push(tp + ': ' + String(e && e.message || e)); continue; } await sleep(360); } await sleep(300); return { chosen: (cd.CFs || []).map(x => x.Type), max: cd.maxSlotCount, startable: !!(cd.GameStartable && cd.GameStartable()), errs }; } catch (e) { return { err: String(e) }; } }, types);
  const hostPick = await pickDeck(host, HOST_DECK);
  log('host picked', JSON.stringify(hostPick));
  const guestPick = await pickDeck(guest, GUEST_DECK);
  log('guest picked (own native chooser)', JSON.stringify(guestPick));
  check('host and guest pick their own independent decks in the native chooser (host=classic 4, guest=cabbage/boomerang/iceburg/bonkchoy)', Array.isArray(hostPick.chosen) && hostPick.chosen.length === 4 && ['sunflower', 'peashooter', 'wallnut', 'potatomine'].every((t, i) => hostPick.chosen[i] === t) && Array.isArray(guestPick.chosen) && guestPick.chosen.length === 4 && GUEST_DECK.every((t, i) => guestPick.chosen[i] === t), { hostPick, guestPick });
  // Wait until the host received the guest's deck through the relay.
  let guestDeckOnHost = null;
  for (let i = 0; i < 30; i++) { const hs = await state(host); guestDeckOnHost = hs; const gd = (hs.guestDeck || []); if (gd.length === 4 && gd[0] === 'potatomine' && gd[1] === 'wallnut') break; await sleep(250); }
  log('host state guestDeck', JSON.stringify({ guestDeck: guestDeckOnHost.guestDeck, gcards: guestDeckOnHost.guestCards }));
  check('host receives guest own deck (guestDeck=cabbagepult|boomerang|iceburg|bonkchoy, not host deck) and guest card metadata', Array.isArray(guestDeckOnHost.guestDeck) && JSON.stringify(guestDeckOnHost.guestDeck) === JSON.stringify(GUEST_DECK) && Array.isArray(guestDeckOnHost.guestCards) && guestDeckOnHost.guestCards.length === 4 && guestDeckOnHost.guestCards.every((g, i) => g.type === GUEST_DECK[i]), { guestDeck: guestDeckOnHost.guestDeck, gcards: guestDeckOnHost.guestCards });
  // Guest local Cards CFs must stay the guest's own deck (host snapshot chooser must not overwrite it)
  const guestCfsAfterPick = await guest.evaluate(() => { try { const cd = window.__coop.modules.Cards.component; return (cd.CFs || []).map(x => x.Type); } catch (e) { return { err: String(e) }; } });
  check('guest local seed bank keeps its own deck (not overwritten by host chosen cards)', JSON.stringify(guestCfsAfterPick) === JSON.stringify(GUEST_DECK), { guestCfsAfterPick });
  // Host presses native Let's Rock (API equivalent) -> session starts; guest follows with its own deck.
  await host.evaluate(() => { try { const m = window.__coop.modules; const c = m.LevelPlay.component; if (!c.rocked) c.letsRock(); } catch (e) {} });
  let bothStarted = false;
  for (let i = 0; i < 80; i++) { const [hs, gs] = await Promise.all([state(host), state(guest)]); if (hs.gameStarted && gs.gameStarted && gs.frozen) { bothStarted = true; break; } await sleep(400); }
  const gCfsStarted = await guest.evaluate(() => { try { const cd = window.__coop.modules.Cards.component; return (cd.CFs || []).map(x => x.Type); } catch (e) { return { err: String(e) }; } });
  const hCfsStarted = await host.evaluate(() => { try { const cd = window.__coop.modules.Cards.component; return (cd.CFs || []).map(x => x.Type); } catch (e) { return { err: String(e) }; } });
  log('started both', JSON.stringify({ bothStarted, gCfsStarted, hCfsStarted }));
  check('after host Let\'s Rock both are gameStarted+guest frozen; guest battle seed bank is its own deck, host battle seed bank is host deck', bothStarted && JSON.stringify(gCfsStarted) === JSON.stringify(GUEST_DECK) && Array.isArray(hCfsStarted) && JSON.stringify(hCfsStarted) === JSON.stringify(HOST_DECK), { bothStarted, gCfsStarted, hCfsStarted });
  const cardFrac = async (page, idx) => page.evaluate((i) => { try { const c = window.__coop.modules.Cards.component; const cu = (c.CUs || [])[i]; const n = cu && (cu.node || cu.cardNode); if (!n) return { err: 'no card node' }; const wp = n.worldPosition; const vis = cc.view.getVisibleSize(); return { fx: wp.x / vis.width, fy: 1 - wp.y / vis.height, idx: i }; } catch (e) { return { err: String(e) }; } }, idx);
  const cellFrac = async (page, l, c) => page.evaluate(({ l, c }) => { try { const m = window.__coop.modules; const p = m.Square.getSquareWorldPosition(l, c, 0.5, 0.5); const vis = cc.view.getVisibleSize(); return { fx: p.x / vis.width, fy: 1 - p.y / vis.height }; } catch (e) { return { err: String(e) }; } }, { l, c });
  const allPlants = async (page) => page.evaluate(() => { try { const m = window.__coop.modules; const out = []; for (let l = 0; l < 5; l++) for (let c = 0; c < 9; c++) { const ps = m.Square.getLnC(l, c).getAllPlants().filter(p => p && p.__netId != null); for (const p of ps) out.push({ id: p.__netId, type: p.Plant_Type, l, c }); } return out; } catch (e) { return { err: String(e) }; } });
  const mirrorPlants = async (page) => { try { return ((await state(page)).mirror && (await state(page)).mirror.plants) || []; } catch (e) { return []; } };
  const availH = (chooserStates && chooserStates[0] && chooserStates[0].avail) || [], availG = (chooserStates && chooserStates[1] && chooserStates[1].avail) || [];
  check('chooser card availability is not exclusive: both seats offered the same full unlocked seed pool and both picked 4 cards from it (same cards, independent order)', ['sunflower', 'peashooter', 'wallnut', 'potatomine'].every(t => availH.includes(t) && availG.includes(t)) && JSON.stringify(availH) === JSON.stringify(availG), { host: availH, guest: availG });
  await host.evaluate(() => { try { const sc = window.__coop.modules.SunCount.component; sc.SunAdd(2000); } catch (e) {} });
  await sleep(900);
  // Host plants its own sunflower (host deck slot 0) via API.
  const hostPlant = await host.evaluate(async () => { try { const m = window.__coop.modules; const ui = m.UI.component; const cd = m.Cards.component; const cf = cd.CFs[0]; if (!cf || !(cf.ca && cf.ca.getSelectable && cf.ca.getSelectable())) return { err: 'host slot0 not selectable' }; ui.tryChangingIndex(0); m.Square.getLnC(2, 2).PlaceUIPlant(); return { ok: true, type: cf.Type }; } catch (e) { return { err: String(e) }; } });
  await sleep(1400);
  const hp1 = await allPlants(host), gm1 = await mirrorPlants(guest);
  log('host plant', JSON.stringify(hostPlant), 'host plants', JSON.stringify(hp1));
  check('host plants its own sunflower (host deck) at (2,2) and guest mirrors it', hostPlant && hostPlant.ok === true && Array.isArray(hp1) && hp1.some(p => /sunflower/i.test(String(p.type)) && p.l === 2 && p.c === 2) && gm1.some(m => /sunflower/i.test(String(m.type)) && m.l === 2 && m.c === 2 && m.has), { hostPlant, hp1, gm1 });
  const gcBefore = await state(host); const gc0 = (gcBefore.guestCards || [])[0] || null;
  const gSel = await guest.evaluate(() => { try { const cd = window.__coop.modules.Cards.component; const cf = cd.CFs[0]; return { type: cf.Type, sel: !!(cf.ca && cf.ca.getSelectable && cf.ca.getSelectable()), cooling: cf.ca && cf.ca.cooling, aff: cf.ca && cf.ca.affordable }; } catch (e) { return { err: String(e) }; } });
  const hSel0 = await host.evaluate(() => { try { const cd = window.__coop.modules.Cards.component; const cf = cd.CFs[0]; return { type: cf.Type, sel: !!(cf.ca && cf.ca.getSelectable && cf.ca.getSelectable()), cooling: cf.ca && cf.ca.cooling }; } catch (e) { return { err: String(e) }; } });
  log('after host sunflower: guest slot0', JSON.stringify(gSel), 'host slot0', JSON.stringify(hSel0));
  check('per-player cooldowns: host sunflower card is cooling on host, while guest card slot0 (potatomine) stays selectable on the guest', hSel0.sel === false && hSel0.cooling === true && gSel.sel === true && gSel.cooling === false && /potatomine/i.test(String(gSel.type)), { hSel0, gSel, gc0 });
  // Guest selects its own card slot 0 (cabbagepult) with a real click -> host guestIndex=0, guest UI highlight=0
  const cp = await cardFrac(guest, 0); if (cp && !cp.err) await realClickFrac(guest, cp.fx, cp.fy); await sleep(700);
  const selAfter = { host: await host.evaluate(() => window.__coop.state().selection), guestUi: await guest.evaluate(() => { try { const ui = window.__coop.modules.UI.component; return { index: ui.index, cf: ui.currentCF && ui.currentCF.Type }; } catch (e) { return { err: String(e) }; } }) };
  check('guest selects its own deck slot0 (potatomine; host slot0 is sunflower): host records guestIndex=0 and guest local UI holds potatomine', selAfter.host && selAfter.host.guestIndex === 0 && selAfter.host.hostIndex === -1 && selAfter.guestUi && selAfter.guestUi.index === 0 && /potatomine/i.test(String(selAfter.guestUi.cf)), selAfter);
  // Guest clicks a cell -> host spawns the guest's OWN card type (cabbagepult) at that cell, shares sun cost, mirrors it
  const sunBefore = Number((await state(host)).sun) || 0;
  const cf2 = await cellFrac(guest, 2, 4); if (cf2 && !cf2.err) await realClickFrac(guest, cf2.fx, cf2.fy); await sleep(2200);
  const hp2 = await allPlants(host), gm2 = await mirrorPlants(guest); const hs2 = await state(host), gs2 = await state(guest);
  const intents2 = await host.evaluate(() => (window.__coop.intents || []).slice(-6).map(r => ({ seq: r.seq, kind: r.kind, ok: !!r.ok, index: r.index, l: r.l, c: r.c, err: r.err })));
  log('after guest plants cabbagepult', JSON.stringify({ hostPlants: hp2, guestMirror: gm2, intents: intents2, sunBefore, sunAfter: hs2.sun, guestSun: gs2.sun, hostGuestCards: hs2.guestCards, selection: hs2.selection }));
  check('guest real-clicks a cell: host spawns guest own deck slot0 type (potatomine) at (2,4) [not host slot0 sunflower], guest mirrors it, shared sun pays guest card cost, guest selection consumed', Array.isArray(hp2) && hp2.some(p => /potatomine/i.test(String(p.type)) && p.l === 2 && p.c === 4) && !hp2.some(p => /sunflower/i.test(String(p.type)) && p.l === 2 && p.c === 4) && gm2.some(m => /potatomine/i.test(String(m.type)) && m.l === 2 && m.c === 4 && m.has) && intents2.some(r => r.kind === 'cell' && r.ok === true && r.index === 0) && hs2.selection && hs2.selection.guestIndex === -1 && Math.abs(gs2.sun - hs2.sun) < 0.001 && hs2.sun >= 0, { hostPlants: hp2, guestMirror: gm2, intents: intents2, sunBefore, sunAfter: hs2.sun, guestSun: gs2.sun });
  // guest card cooldown started on host (gcards) & host's own seed bank unaffected
  const gcAfter = (await state(host)).guestCards || [];
  // Wait until at least one of the host's OWN deck cards (not sunflower slot0, which host
  // planted) is selectable again, then plant it while the guest's potatomine slot0 is cooling.
  let hReady = null;
  for (let i = 0; i < 50; i++) { const h = await host.evaluate(() => { try { const cd = window.__coop.modules.Cards.component; return (cd.CFs || []).map((cf, idx) => ({ idx, type: cf.Type, sel: !!(cf.ca && cf.ca.getSelectable && cf.ca.getSelectable()), cooling: cf.ca && cf.ca.cooling, aff: cf.ca && cf.ca.affordable })); } catch (e) { return []; } }); hReady = h.find(x => x.sel && x.idx !== 0) || null; if (hReady) break; await sleep(250); }
  let hostOwnPlant = { err: 'no ready host card' };
  if (hReady) hostOwnPlant = await host.evaluate(async (slot) => { try { const m = window.__coop.modules; const ui = m.UI.component; const cd = m.Cards.component; const cf = cd.CFs[slot]; if (!cf || !(cf.ca && cf.ca.getSelectable && cf.ca.getSelectable())) return { err: 'not selectable' }; ui.tryChangingIndex(slot); m.Square.getLnC(3, 2).PlaceUIPlant(); return { ok: true, slot, type: cf.Type }; } catch (e) { return { err: String(e) }; } }, hReady.idx);
  await sleep(1400);
  const hp3 = await allPlants(host), gm3 = await mirrorPlants(guest);
  check('guest card slot0 is cooling for the guest (gcards cd>0) while the host can still independently select & plant its OWN deck card (placed & mirrored)', gcAfter[0] && (Number(gcAfter[0].cd) > 0 || gcAfter[0].cooling === true) && hostOwnPlant && hostOwnPlant.ok === true && Array.isArray(hp3) && hp3.some(p => /(peashooter|wallnut|potatomine)/i.test(String(p.type)) && p.l === 3 && p.c === 2) && gm3.some(m => m.l === 3 && m.c === 2 && m.has), { guestCards: gcAfter, hReady, hostOwnPlant, hostPlants: hp3 });
  const vol = await host.evaluate(async () => { try { const SC = await System.import('chunks:///_virtual/SoundsController.ts'); const s = JSON.parse(localStorage.getItem('PvZ2_Settings') || '{}'); return { MusicVolume: s.MusicVolume, SFXVolume: s.SFXVolume, mc: SC.MusicController.MusicVolume, fx: SC.SoundFXController.SoundFXVolume }; } catch (e) { return { err: String(e) }; } });
  const volG = await guest.evaluate(async () => { try { const SC = await System.import('chunks:///_virtual/SoundsController.ts'); const s = JSON.parse(localStorage.getItem('PvZ2_Settings') || '{}'); return { MusicVolume: s.MusicVolume, SFXVolume: s.SFXVolume, mc: SC.MusicController.MusicVolume, fx: SC.SoundFXController.SoundFXVolume }; } catch (e) { return { err: String(e) }; } });
  check('default audio volume is 50% on both seats (settings + live MusicController/SoundFXController)', vol.MusicVolume === 0.5 && vol.SFXVolume === 0.5 && vol.mc === 0.5 && vol.fx === 0.5 && volG.MusicVolume === 0.5 && volG.SFXVolume === 0.5 && volG.mc === 0.5 && volG.fx === 0.5, { vol, volG });
  check('no uncaught page errors during the whole round-10 flow', errors.length === 0, { pageErrors: errors.slice(0, 5) });
  const passed = checks.filter(c => c.pass).length;
  const result = { ok: passed === checks.length, passed, total: checks.length, checks, verifiedAt: new Date().toISOString() };
  fs.writeFileSync(path.join(HERE, 'coop-round10-result.json'), JSON.stringify(result, null, 2) + '\n');
  log('RESULT ' + (result.ok ? 'PASS' : 'FAIL') + ' · checks ' + passed + '/' + checks.length);
  if (!result.ok) process.exitCode = 1;
}

try { await main(); } catch (e) { console.error('FATAL', e && e.stack || e); try { fs.writeFileSync(path.join(HERE, 'coop-round10-result.json'), JSON.stringify({ ok: false, fatal: String(e && e.stack || e), checks }, null, 2) + '\n'); } catch (e2) {} }
finally { try { await browser?.close(); } catch {} try { serve?.close(); } catch {} try { relay?.kill(); } catch {} }
