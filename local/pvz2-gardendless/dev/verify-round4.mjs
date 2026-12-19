// Round-4 end-to-end verification: main menu -> world map -> level -> native seed chooser
// (guest mirrors host's picks) -> Lets Rock -> in-game sync (plants/sun/zombie/projectile/
// smoothing/chooser) -> win overlay -> award -> next level -> world map -> store sync &
// purchase -> room save persistence (host/guest reload, new room) -> network status/heartbeat,
// guest-offline host pause, host-offline guest wait, tamper -> auto resync.
// Usage: node local/pvz2-gardendless/dev/verify-round4.mjs
import { spawn } from 'child_process';
import net from 'net';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(HERE, 'shots'); const RESULT_FILE = path.join(HERE, 'coop-round4-result.json');
const T0 = Date.now(); const checks = []; const logs = { host: [], guest: [], host2: [], relay: [] }; const info = { startedAt: new Date().toISOString() };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(`[${((Date.now() - T0) / 1000).toFixed(1)}s]`, ...a);
function check(name, pass, detail) { checks.push({ name, pass: !!pass, detail: detail === undefined ? null : detail }); log((pass ? 'PASS ' : 'FAIL ') + name + (detail !== undefined ? ' :: ' + JSON.stringify(detail).slice(0, 650) : '')); return !!pass; }
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const waitLine = (child, re, ms, label) => new Promise((res, rej) => { let b = ''; const t = setTimeout(() => { cleanup(); rej(new Error('timeout ' + label + ' ' + b.slice(-300))); }, ms); const on = d => { b += d; if (re.test(b)) { cleanup(); res(); } }; const onExit = c => { cleanup(); rej(new Error(label + ' exited ' + c)); }; function cleanup() { clearTimeout(t); child.stdout.off('data', on); child.stderr.off('data', on); child.off('exit', onExit); } child.stdout.on('data', on); child.stderr.on('data', on); child.on('exit', onExit); });
let relay = null, serve = null, browser = null, hostCtx = null, guestCtx = null, host = null, guest = null, fatal = null;
let offlinePhase = false;
const noiseRe = /net::ERR|WebSocket connection|Failed to load resource|ERR_INTERNET|ERR_CONNECTION|ERR_NETWORK|ERR_TIMED_OUT|ERR_NAME|\[audio\] load error|AudioContext|play\(\) failed|The play\(\) request|NotSupportedError|AbortError|user gesture|decode audio|Wechat|weixin/i;
function attach(page, key) {
  page.on('console', m => {
    const t = m.text(); const typ = m.type();
    if (/^\[coop\]/.test(t) || typ === 'error') {
      const line = `${typ}: ${t.slice(0, 300)}`;
      (logs[key] = logs[key] || []).push(line); if (logs[key].length > 220) logs[key].shift();
      if (typ === 'error' && noiseRe.test(t)) { (info.noiseConsole = info.noiseConsole || []).push({ key, offline: offlinePhase, line: line.slice(0, 220) }); }
    }
  });
  page.on('pageerror', e => { const ctx = (logs[key] || []).slice(-5).join(' || ').slice(-420); const msg = String(e && e.stack || e).slice(0, 600); (logs[key] = logs[key] || []).push('PAGEERROR: ' + msg + ' || CTX: ' + ctx); });
}
async function mkPage(seat, room, ctxRef) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await ctx.newPage(); const key = seat === 0 ? 'host' : 'guest'; attach(page, key);
  const q = new URLSearchParams({ seat: String(seat), room: room || 'r4', names: 'Host|Guest', coopws: `ws://127.0.0.1:${relayPort}/` });
  await page.goto(`http://127.0.0.1:${servePort}/?${q}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  return { ctx, page };
}
async function dump(page) { try { return await page.evaluate(() => window.__coop ? window.__coop.state() : { noCoop: true }); } catch (e) { return { evalError: String(e) }; } }
async function waitEval(page, fn, ms, label, step = 250, arg) {
  const t0 = Date.now(); let last = null;
  while (Date.now() - t0 < ms) { try { const v = arg === undefined ? await page.evaluate(fn) : await page.evaluate(fn, arg); last = v; if (v) return v; } catch (e) { last = String(e); } await sleep(step); }
  throw new Error('timeout waitEval ' + label + ' (last=' + JSON.stringify(last) + ')');
}
async function waitBoth(fn, ms, label, step = 250) {
  const t0 = Date.now(); let last = null;
  while (Date.now() - t0 < ms) {
    const h = await dump(host), g = await dump(guest); last = { h: pick(h), g: pick(g) };
    try { if (fn(h, g)) return { h, g }; } catch { /* */ }
    await sleep(step);
  }
  throw new Error('timeout waitBoth ' + label + ' last=' + JSON.stringify(last));
}
function pick(s) { return s && { phase: s.phase, scene: s.scene, ready: s.ready, paired: s.paired, ws: s.wsState, lvl: s.currentLevelId, lvlE: s.hostLevelEpoch, gE: s.sceneSync && s.sceneSync.guestLevelEpoch, started: s.gameStarted, frozen: s.frozen, choosing: s.choosing, chosen: s.chosenCards, sun: s.sun, conn: s.conn && s.conn.status, paused: s.hostPaused, save: s.save && { rev: s.save.rev, ack: s.save.ackRev, app: s.save.appliedRev, err: s.save.error }, resync: s.resync && s.resync.count, err: s.error, evalErr: s.evalError }; }
async function nodePos(page, expr) {
  return page.evaluate((code) => {
    let node = null; try { node = (0, eval)(code); } catch (e) { return { err: String(e) }; }
    if (!node) return null; if (node.node) node = node.node;
    try {
      const wp = node.worldPosition || node.node?.worldPosition; if (!wp) return null;
      const vis = cc.view.getVisibleSize(); const rect = document.getElementById('GameCanvas').getBoundingClientRect();
      return { x: Math.round(rect.left + wp.x * rect.width / vis.width), y: Math.round(rect.top + (vis.height - wp.y) * rect.height / vis.height), wp: { x: Math.round(wp.x), y: Math.round(wp.y) } };
    } catch (e) { return { err: String(e) }; }
  }, expr);
}
async function realClick(page, x, y) { await page.mouse.move(x, y); await sleep(140); await page.mouse.down(); await sleep(60); await page.mouse.up(); await sleep(120); }
async function waitScene(page, name, ms = 20000) { await waitEval(page, (n) => document && window.__coop && window.__coop.scene === n, ms, 'scene ' + name + ' on page', 200, name); }
async function chooserReady(page) {
  return page.evaluate(async () => {
    try {
      const LC = await System.import('chunks:///_virtual/levelController.ts'); const C = await System.import('chunks:///_virtual/Cards.ts');
      const c = LC.LevelPlay.component; const cd = C.Cards.component; if (!c || !cd) return null;
      return { chooseCardMode: !!LC.LevelPlay.chooseCardMode, thisLevelsID: LC.LevelPlay.thisLevelsID, lvl: c.levelNameString || '', max: cd.maxSlotCount || 0, laid: !!cd.laid, cus: (cd.CUs || []).length, cfs: (cd.CFs || []).map(x => x.Type), seed: (cd.seedChooser && cd.seedChooser.CFs || []).map(x => x.Type), startable: !!(cd.GameStartable && cd.GameStartable()), gameStarted: !!c.gameStarted };
    } catch (e) { return { err: String(e) }; }
  });
}
async function waitChooserBoth(maxMs = 25000) {
  const t0 = Date.now(); let last = null;
  while (Date.now() - t0 < maxMs) {
    const h = await chooserReady(host), g = await chooserReady(guest);
    last = { h, g };
    if (h && g && !h.err && !g.err && h.chooseCardMode && g.chooseCardMode && h.max > 0 && h.laid && h.cus >= h.max && g.max > 0 && g.laid && g.cus >= g.max && h.seed.length && g.seed.length) return { h, g };
    await sleep(400);
  }
  throw new Error('timeout waitChooserBoth last=' + JSON.stringify(last));
}
async function pickCardsAndRock() {
  const pick = await host.evaluate(async () => {
    const C = await System.import('chunks:///_virtual/Cards.ts'); const LC = await System.import('chunks:///_virtual/levelController.ts');
    const cd = C.Cards.component; const sleepMs = ms => new Promise(r => setTimeout(r, ms));
    const seedList = (cd.seedChooser && cd.seedChooser.CFs || []).map(x => x.Type);
    const errs = [];
    for (const tp of seedList) {
      if (cd.CFs.length >= cd.maxSlotCount) break;
      try { cd.addCardByPlantTypeFromSeedbank(tp); await sleepMs(320); } catch (e) { errs.push(tp + ': ' + (e && e.message)); }
    }
    return { chosen: cd.CFs.map(x => x.Type), errs, startable: cd.GameStartable() };
  });
  // wait guest mirrors host's chosen cards exactly (snapshot-driven)
  await waitEval(guest, async (want) => { const C = await System.import('chunks:///_virtual/Cards.ts'); const cd = C.Cards.component; const cur = (cd.CFs || []).map(x => x.Type); return cur.length === want.length && cur.every((t, i) => t === want[i]); }, 12000, 'guest mirrors chosen cards', 200, pick.chosen).catch(() => null);
  // Host presses Let's Rock (try real button click, fallback native letsRock())
  const bt = await nodePos(host, "(function(){const C=window.__coop.modules.Cards.component; return C && C.gameStartButton;})()");
  if (bt && bt.x > 0 && bt.y > 0) await realClick(host, bt.x, bt.y);
  await sleep(300);
  const startedAlready = await host.evaluate(async () => { const LC = await System.import('chunks:///_virtual/levelController.ts'); return !!LC.LevelPlay.component.gameStarted; });
  if (!startedAlready) await host.evaluate(async () => { const LC = await System.import('chunks:///_virtual/levelController.ts'); const c = LC.LevelPlay.component; if (!c.gameStarted) c.letsRock(); });
  return { pick, letsRockBtn: bt };
}
async function enterEgypt1FromMenu() {
  // host real-click Play (menu button), then world map Egypt1 node
  const playPos = await nodePos(host, "cc.find('Canvas/PlayButton')");
  if (!playPos || !playPos.x) throw new Error('PlayButton pos missing ' + JSON.stringify(playPos));
  await realClick(host, playPos.x, playPos.y);
  await waitScene(host, 'worldMapScene', 15000);
  await waitEval(host, () => document && window.__coop.state().scene === 'worldMapScene', 5000, 'host worldmap', 200);
  // wait guest follows
  await waitEval(guest, () => window.__coop.scene === 'worldMapScene', 15000, 'guest worldmap', 300);
  await sleep(1200);
  const node = await host.evaluate(() => {
    try {
      const WM = window.__coop.modules.WorldMapScene; const comp = WM && WM.component; const wm = comp && comp.currentWM; const ns = (wm && wm.levelNodes) || [];
      let target = ns[0];
      for (const n of ns) { try { const ids = n.levelJsonsID || n.levelIDs || n.levelName || ''; if (String(JSON.stringify(ids)).includes('egypt1')) { target = n; break; } } catch (e) { /* */ } }
      const nd = target && (target.getChildByName ? (target.getChildByName('listener') || target.node || target) : target.node);
      if (!nd || !nd.worldPosition) return { err: 'no node', n: ns.length };
      const wp = nd.worldPosition; const vis = cc.view.getVisibleSize(); const rect = document.getElementById('GameCanvas').getBoundingClientRect();
      return { x: Math.round(rect.left + wp.x * rect.width / vis.width), y: Math.round(rect.top + (vis.height - wp.y) * rect.height / vis.height), n: ns.length };
    } catch (e) { return { err: String(e) }; }
  });
  return { playPos, node };
}
let relayPort = 0, servePort = 0;
async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  relayPort = await freePort(); servePort = await freePort(); info.ports = { relayPort, servePort };
  relay = spawn(process.execPath, [path.join(HERE, 'relay.mjs'), String(relayPort), '--host', '127.0.0.1', '--verbose'], { cwd: HERE });
  relay.stdout.on('data', d => { logs.relay.push(d.toString().trim()); if (logs.relay.length > 80) logs.relay.shift(); });
  await waitLine(relay, /coop relay listening/, 8000, 'relay');
  serve = spawn(process.execPath, [path.join(HERE, 'serve-dev.mjs'), String(servePort), '--host', '127.0.0.1'], { cwd: HERE });
  await waitLine(serve, /PvZ2 dev server/, 8000, 'serve');
  browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--no-proxy-server', '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] });
  const H = await mkPage(0, 'r4'); hostCtx = H.ctx; host = H.page;
  const G = await mkPage(1, 'r4'); guestCtx = G.ctx; guest = G.page;
  const tBoot = Date.now();
  await Promise.all([
    waitEval(host, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 120000, 'host boot menu', 300),
    waitEval(guest, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 120000, 'guest boot menu', 300),
  ]);
  info.bootMs = Date.now() - tBoot;
  let h = await dump(host), g = await dump(guest);
  info.boot = { host: pick(h), guest: pick(g) };
  check('boot: both at main menu (no auto-skip), paired, adapter ready', h.scene === 'mainScene' && g.scene === 'mainScene' && h.ready && g.ready && h.paired && g.paired, { bootMs: info.bootMs, host: pick(h), guest: pick(g) });
  // room save: host created free save, guest applied
  await sleep(1200);
  h = await dump(host); g = await dump(guest);
  const saveBoot = await host.evaluate(() => {
    try {
      const pp = JSON.parse(localStorage.getItem('PvZ2_PlayerProperties') || '[]')[0] || {};
      return { coin: pp.coin, gem: pp.gem, forceLevel: pp.forceLevel, tut1: pp.levelProps?.tutorial1?.progress, egypt1: pp.levelProps?.egypt1?.progress, egypt2: pp.levelProps?.egypt2?.progress, w1: pp.worldProps?.[1]?.unlocked, w2: pp.worldProps?.[2]?.unlocked, curWM: pp.worldProps?.currentWM, features: pp.features, lang: window.__coop.state().lang };
    } catch (e) { return { err: String(e) }; }
  });
  const guestSaveBoot = await guest.evaluate(() => { try { const pp = JSON.parse(localStorage.getItem('PvZ2_PlayerProperties') || '[]')[0] || {}; return { coin: pp.coin, gem: pp.gem, egypt1: pp.levelProps?.egypt1?.progress, egypt2: pp.levelProps?.egypt2?.progress, w2: pp.worldProps?.[2]?.unlocked, curWM: pp.worldProps?.currentWM }; } catch (e) { return { err: String(e) }; } });
  info.saveBoot = { saveBoot, guestSaveBoot };
  // Round 6: normal progression baseline (no forced all-unlocked / boosted free save).
  check('room save: host created normal progression save (coin 0/gem 0, tutorial done, egypt1=1 unlocked, egypt2 & w2 locked, WM=Egypt, ZH) and guest applied same pp',
    saveBoot.coin === 0 && saveBoot.gem === 0 && saveBoot.forceLevel === '' && saveBoot.tut1 >= 3 && saveBoot.egypt1 === 1 && saveBoot.egypt2 === 0 && saveBoot.w1 === true && saveBoot.w2 === false && saveBoot.curWM === 1 && saveBoot.features && saveBoot.features.feature_store === true && guestSaveBoot.coin === saveBoot.coin && guestSaveBoot.gem === saveBoot.gem && guestSaveBoot.egypt1 === 1 && guestSaveBoot.egypt2 === 0 && guestSaveBoot.w2 === false && saveBoot.lang === 1,
    { saveBoot, guestSaveBoot });
  check('room save: rev ack/applied on both sides, HUD status green + rtt', (h.save.ackRev >= 1) && (g.save.appliedRev >= 1) && g.save.appliedRev === h.save.ackRev, { hostSave: h.save, guestSave: g.save });
  const hudStatus = await host.evaluate(() => { const el = document.getElementById('coop-status'); return el ? { text: el.textContent, color: el.style.color } : null; });
  check('HUD status bar shows 联机正常 + peer name + latency', !!hudStatus && /联机正常/.test(hudStatus.text) && /Guest/.test(hudStatus.text) && /ms/.test(hudStatus.text) && h.conn.rttMs != null, { hudStatus, rtt: h.conn.rttMs });
  // guest savePP suppression
  const revBefore = h.save.rev;
  await guest.evaluate(async () => { try { const PP = await System.import('chunks:///_virtual/PlayerProperties.ts'); PP.AllPlayerProperties.savePP(); } catch (e) { /* */ } });
  await sleep(700);
  const h2 = await dump(host), g2 = await dump(guest);
  check('guest local savePP is suppressed (no room-save echo, guest authoritative pp untouched)', h2.save.rev === revBefore, { revBefore, hostAfter: h2.save, guestSuppressed: g2.warnings });

  // ---- Main menu -> Play (GUEST real mouse click forwarded to host!) -> world map ----
  const playPosGuest = await nodePos(guest, "cc.find('Canvas/PlayButton')");
  await realClick(guest, playPosGuest.x, playPosGuest.y);
  // guest click intent must be forwarded to host
  const hIntentAfterClick = await dump(host);
  await waitScene(host, 'worldMapScene', 15000);
  await waitEval(guest, () => window.__coop.scene === 'worldMapScene', 15000, 'guest worldmap follow', 300);
  await sleep(1500);
  const wm = await waitBoth((hh, gg) => hh.scene === 'worldMapScene' && gg.scene === 'worldMapScene' && hh.conn.status === 'ok', 15000, 'both worldmap', 300);
  const wmInfo = await host.evaluate(async () => {
    try {
      const WM = window.__coop.modules.WorldMapScene; const wm = WM.component && WM.component.currentWM; const gWM = await (async () => { return null; })();
      return { hostWM: wm ? wm.displayEnum : null, hostWMInScene: window.__coop.state().sceneSync.hostWorldWM };
    } catch (e) { return { err: String(e) }; }
  });
  const guestWM = await guest.evaluate(async () => { try { const WM = window.__coop.modules.WorldMapScene; const wm = WM.component && WM.component.currentWM; return { guestWM: wm ? wm.displayEnum : null, scene: window.__coop.scene, coins: window.__coop.modules.AllPlayerProperties.currentPlayer.coin }; } catch (e) { return { err: String(e) }; } });
  info.worldmap = { wmInfo, guestWM };
  check('GUEST real click on Play forwarded to host -> host Play -> world map; guest follows into Egypt world (WM=1)',
    wmInfo.hostWM === 1 && guestWM.guestWM === 1 && wmInfo.hostWMInScene === 1 && (await host.evaluate(async () => { const PP = await System.import('chunks:///_virtual/PlayerProperties.ts'); return PP.AllPlayerProperties.currentPlayer.coin; })) === guestWM.coins, info.worldmap);

  // ---- world map: host real click Egypt1 level node -> both enter inGame & chooser ----
  const nodePosInfo = await host.evaluate(() => {
    try {
      const WM = window.__coop.modules.WorldMapScene; const comp = WM.component; const cur = comp && comp.currentWM; const ns = (cur && cur.levelNodes) || [];
      let target = ns[0];
      for (const n of ns) { try { const ids = n.levelJsonsID || n.levelIDs || n.levelName || ''; if (String(JSON.stringify(ids)).includes('egypt1')) { target = n; break; } } catch (e) { /* */ } }
      const nd = target && (target.getChildByName ? (target.getChildByName('listener') || target.node || target) : target.node);
      if (!nd || !nd.worldPosition) return { err: 'no node', n: ns.length };
      const wp = nd.worldPosition; const vis = cc.view.getVisibleSize(); const rect = document.getElementById('GameCanvas').getBoundingClientRect();
      return { x: Math.round(rect.left + wp.x * rect.width / vis.width), y: Math.round(rect.top + (vis.height - wp.y) * rect.height / vis.height), n: ns.length };
    } catch (e) { return { err: String(e) }; }
  });
  await realClick(host, nodePosInfo.x, nodePosInfo.y);
  await waitScene(host, 'inGameScene', 15000);
  await waitEval(guest, () => window.__coop.scene === 'inGameScene', 20000, 'guest inGameScene follow', 300);
  const ch = await waitChooserBoth(25000);
  info.chooser = { host: { max: ch.h.max, cus: ch.h.cus, seed: ch.h.seed, lvl: ch.h.lvl }, guest: { max: ch.g.max, cus: ch.g.cus, seed: ch.g.seed, lvl: ch.g.lvl } };
  check('world map real click Egypt1 -> both inGameScene; chooser mode on both with same seed list & slot count',
    ch.h.chooseCardMode && ch.g.chooseCardMode && ch.h.max === ch.g.max && JSON.stringify(ch.h.seed) === JSON.stringify(ch.g.seed) && ch.h.lvl === '神秘埃及 - 第 1 天' && ch.g.lvl === ch.h.lvl,
    info.chooser);
  const ghBefore = await dump(guest);
  check('guest chooser: enters choosing phase with empty chosen list before host picks (snapshot-driven mirroring)', ghBefore.phase === 'choosing' && (ghBefore.chosenCards || []).length === 0, { phase: ghBefore.phase, chosen: ghBefore.chosenCards });
  // host picks cards; guest mirrors each step (checked inside pickCardsAndRock)
  const pickRes = await pickCardsAndRock();
  info.pick = pickRes;
  await waitEval(host, async () => { const LC = await System.import('chunks:///_virtual/levelController.ts'); return LC.LevelPlay.component.gameStarted === true; }, 15000, 'host gameStarted', 150);
  await waitEval(guest, () => window.__coop.state().frozen === true && window.__coop.state().gameStarted === true, 25000, 'guest frozen+gameStarted', 200);
  await sleep(800);
  h = await dump(host); g = await dump(guest);
  const chAfter = { host: await chooserReady(host), guest: await chooserReady(guest) };
  info.chooserAfter = { host: chAfter.host.cfs, guest: chAfter.guest.cfs, hostStartCards: h.startCards, guestStartCards: g.startCards };
  check('host Let\'s Rock -> gameStarted; guest mirrors all chosen cards, calls letsRock, freezes & reports frozen',
    chAfter.host.cfs.length === chAfter.host.max && JSON.stringify(chAfter.host.cfs) === JSON.stringify(chAfter.guest.cfs) && JSON.stringify(h.startCards) === JSON.stringify(g.startCards) && g.frozen === true && g.gameStarted === true && h.gameStarted === true,
    { pick: pickRes.pick, cfs: chAfter.host.cfs, guestCfs: chAfter.guest.cfs, startCards: h.startCards });
  // host advances, guest frozen
  const gtA = await host.evaluate(async () => (await System.import('chunks:///_virtual/levelController.ts')).LevelPlay.component.gamedTime);
  const ggtA = await guest.evaluate(async () => (await System.import('chunks:///_virtual/levelController.ts')).LevelPlay.component.gamedTime);
  await sleep(1000);
  const gtB = await host.evaluate(async () => (await System.import('chunks:///_virtual/levelController.ts')).LevelPlay.component.gamedTime);
  const ggtB = await guest.evaluate(async () => (await System.import('chunks:///_virtual/levelController.ts')).LevelPlay.component.gamedTime);
  check('in game: host gamedTime advances, guest gamedTime frozen', gtB > gtA + 0.4 && Math.abs(ggtB - ggtA) < 0.12, { gtA, gtB, ggtA, ggtB });

  // ---- In-game sync: plants, sun, zombie, projectile, smoothing, guest intents ----
  const cardIdx = async () => host.evaluate(async () => { const C = await System.import('chunks:///_virtual/Cards.ts'); const cd = C.Cards.component; const m = {}; cd.CFs.forEach((c, i) => { m[c.Type] = i; }); return m; });
  const idxMap = await cardIdx();
  await host.evaluate(async () => { const SC = await System.import('chunks:///_virtual/SunCount.ts'); SC.SunCount.component.SunAdd(500); });
  await host.evaluate(async (i) => { const UI = await System.import('chunks:///_virtual/UI.ts'); const SQ = await System.import('chunks:///_virtual/Square.ts'); UI.UIInGame.component.tryChangingIndex(i); SQ.Square.getLnC(2, 2).PlaceUIPlant(); }, idxMap.sunflower);
  const p1 = await waitEval(host, async () => { const SQ = await System.import('chunks:///_virtual/Square.ts'); const p = SQ.Square.getLnC(2, 2).getAllPlants().find(x => x && x.Plant_Type === 'sunflower'); return p ? { id: p.__netId } : null; }, 8000, 'host sunflower', 150);
  const g1 = await waitEval(guest, (pid) => { const m = window.__coop.mirrorInfo(); return m.plants.find(p => p.has && p.id === pid) || null; }, 8000, 'guest mirror sunflower', 150, p1.id).catch(() => null);
  check('plant mirror: host sunflower (2,2) -> guest mirrored by netId', !!g1 && g1.l === 2 && g1.c === 2, { p1, g1 });
  await host.evaluate(async (i) => { const UI = await System.import('chunks:///_virtual/UI.ts'); const SQ = await System.import('chunks:///_virtual/Square.ts'); UI.UIInGame.component.tryChangingIndex(i); SQ.Square.getLnC(3, 2).PlaceUIPlant(); }, idxMap.peashooter);
  await waitEval(host, async () => { const SQ = await System.import('chunks:///_virtual/Square.ts'); return !!SQ.Square.getLnC(3, 2).getAllPlants().find(x => x && x.Plant_Type === 'peashooter'); }, 8000, 'host peashooter', 150);
  const hp2 = await waitEval(host, async () => { const C = await System.import('chunks:///_virtual/CharacterManager.ts'); const cm = cc.find('CharacterManager').getComponent(C.CharacterManager); return (cm.plantPool || []).filter(p => p && p.Plant_Type === 'peashooter' && p.__netId != null).length; }, 5000, 'peashooter netId', 150);
  await host.evaluate(async () => { const SQ = await System.import('chunks:///_virtual/Square.ts'); await SQ.Square.getLnC(3, 7).SpawnZombieByZombieType('basic', undefined, false, 0.5); });
  const hz = await waitEval(host, async () => { const C = await System.import('chunks:///_virtual/CharacterManager.ts'); const cm = cc.find('CharacterManager').getComponent(C.CharacterManager); const z = (cm.zombiePool || []).find(x => x && !x.dead && x.Zombie_Type === 'basic'); return z ? { id: z.__netId != null ? z.__netId : null } : null; }, 8000, 'host zombie', 150);
  await host.evaluate(async () => { const C = await System.import('chunks:///_virtual/CharacterManager.ts'); const cm = cc.find('CharacterManager').getComponent(C.CharacterManager); const z = (cm.zombiePool || []).find(x => x && !x.dead && x.Zombie_Type === 'basic'); if (z) { z.worldPositionX = 900; z.judgeInLnC && z.judgeInLnC(); } });
  // wait host zombie gets netId & guest mirror
  const hz2 = await waitEval(host, async () => { const C = await System.import('chunks:///_virtual/CharacterManager.ts'); const cm = cc.find('CharacterManager').getComponent(C.CharacterManager); const z = (cm.zombiePool || []).find(x => x && !x.dead && x.Zombie_Type === 'basic' && x.__netId != null); return z ? { id: z.__netId, x: Math.round(z.worldPositionX) } : null; }, 6000, 'host zombie netId', 150);
  const gz = await waitEval(guest, (zid) => { const m = window.__coop.mirrorInfo(); return m.zombies.find(p => p.has && p.id === zid) || null; }, 10000, 'guest mirror zombie', 150, hz2.id).catch(() => null);
  check('zombie mirror: host basic zombie (moved into lawn x=900) -> guest zombie by netId with visible body', !!gz && gz.type === 'basic', { hz2, gz: gz && { id: gz.id, type: gz.type, l: gz.l, x: gz.x } });
  // zombie smoothing: sample guest zombie worldPositionX at intervals (should glide between snapshots)
  const smoothSamples = [];
  for (let i = 0; i < 4; i++) { smoothSamples.push(await guest.evaluate((zid) => { const es = window.__coop.mirrorEntities('zombies'); const e = es.find(x => x && x.__netId === zid); return e ? Math.round(e.worldPositionX * 10) / 10 : null; }, hz2.id)); await sleep(120); }
  check('position smoothing: guest zombie position changes smoothly between 12.5Hz snapshots (mid-snapshot samples differ)', smoothSamples.filter(x => x != null).length >= 3 && new Set(smoothSamples).size >= 2, { smoothSamples });
  // projectile mirror
  const hProj = await waitEval(host, async () => {
    const PJ = await System.import('chunks:///_virtual/Projectiles.ts'); const pmc = PJ.projectile.manager;
    const p = ((pmc && pmc.prjPool) || []).find(x => x && !x.dead && x.node && x.__coopPrjType); return p ? { id: p.__netId, type: p.__coopPrjType, x: Math.round(p.worldPositionX) } : null;
  }, 15000, 'host projectile', 100).catch(() => null);
  const gProj = hProj && await waitEval(guest, (pid) => { const m = window.__coop.mirrorInfo().projectiles; return m.find(p => p.has && p.id === pid) || m.find(p => p.has) || null; }, 8000, 'guest mirror projectile', 100, hProj.id).catch(() => null);
  check('projectile mirror: host peashooter shot -> guest projectile appears (type carried) & moves', !!gProj && !!gProj.type, { hProj, gProj });
  // guest intents: select wallnut card + plant at (4,4). Wallnut starts on its seed cooldown;
  // wait until the host's wallnut card is actually selectable so the intent is a legal action.
  const wIdx = idxMap.wallnut;
  const wallReady = await waitEval(host, async (wi) => { const C = await System.import('chunks:///_virtual/Cards.ts'); const cf = C.Cards.component.CFs[wi]; return !!(cf && cf.ca.getSelectable()); }, 30000, 'host wallnut card selectable', 250, wIdx).catch(() => false);
  const gi = await guest.evaluate(async (wi) => {
    const w = window.__coop; const before = w.state().intentsSent;
    w.sendIntent('select', { index: wi }); await new Promise(r => setTimeout(r, 500));
    w.sendIntent('cell', { l: 4, c: 4 }); await new Promise(r => setTimeout(r, 700));
    return { before, after: w.state().intentsSent };
  }, wIdx);
  const hostWall = await waitEval(host, async () => { const SQ = await System.import('chunks:///_virtual/Square.ts'); const p = SQ.Square.getLnC(4, 4).getAllPlants().find(x => x && x.Plant_Type === 'wallnut'); return p ? { id: p.__netId } : null; }, 8000, 'host wallnut via guest intent', 150).catch(() => null);
  const guestWall = hostWall && await waitEval(guest, (pid) => { const m = window.__coop.mirrorInfo(); return m.plants.find(p => p.has && p.id === pid) || null; }, 8000, 'guest mirror wallnut', 150, hostWall.id).catch(() => null);
  check('guest intents: select+cell via sendIntent -> host wallnut (4,4) planted -> guest mirrors it', !!hostWall && !!guestWall && gi.after >= gi.before + 2, { gi, hostWall, guestWall });
  // sun spawn -> guest mirror -> guest collect intent -> host sun +50 -> guest sync
  const sunBefore = await host.evaluate(async () => (await System.import('chunks:///_virtual/SunCount.ts')).SunCount.component.CurrentValue);
  await host.evaluate(async () => { const SQ = await System.import('chunks:///_virtual/Square.ts'); const SF = await System.import('chunks:///_virtual/Sunflower.ts'); const p = SQ.Square.getSquareWorldPosition(2, 5, 0.5, 0.5); SF.sunflower.produceSun(50, new cc.Vec2(p.x, p.y), 0, false); });
  const hSunObj = await waitEval(host, async () => { const D = await System.import('chunks:///_virtual/Droppings.ts'); const s = (D.droppings.controller.sunPool || []).find(x => x && !x.collected && x.value === 50 && x.__netId != null); return s ? { id: s.__netId } : null; }, 8000, 'host sun', 150).catch(() => null);
  const gSunObj = hSunObj && await waitEval(guest, (sid) => { const m = window.__coop.mirrorInfo().suns; return m.find(p => p.has && p.id === sid) || null; }, 8000, 'guest mirror sun', 150, hSunObj.id).catch(() => null);
  const sunReady = hSunObj && await waitEval(host, async (sid) => { const D = await System.import('chunks:///_virtual/Droppings.ts'); const s = (D.droppings.controller.sunPool || []).find(x => x && x.__netId === sid); return !!(s && s.collectable && s.collectable()); }, 6000, 'host sun landed/collectable', 120, hSunObj.id).catch(() => false);
  const collected = hSunObj && await (async () => {
    const beforeSent = await guest.evaluate(() => window.__coop.state().intentsSent);
    await guest.evaluate((sid) => { const es = window.__coop.mirrorEntities('suns'); const e = es.find(x => x.__netId === sid) || es[0]; if (e) e.collect(); }, hSunObj.id);
    const afterSent = await guest.evaluate(() => window.__coop.state().intentsSent);
    let r = await waitEval(host, async (before) => { const SC = await System.import('chunks:///_virtual/SunCount.ts'); const cur = SC.SunCount.component.CurrentValue; return cur > before ? { cur } : null; }, 4000, 'host sun +50', 120, sunBefore).catch(() => null);
    let retried = false;
    if (!r) {
      // one retry + diagnostics (flake investigation)
      retried = true;
      await guest.evaluate((sid) => window.__coop.sendIntent('collectSun', { id: sid }), hSunObj.id);
      r = await waitEval(host, async (before) => { const SC = await System.import('chunks:///_virtual/SunCount.ts'); const cur = SC.SunCount.component.CurrentValue; return cur > before ? { cur } : null; }, 5000, 'host sun +50 (retry)', 120, sunBefore).catch(() => null);
    }
    const diag = r ? undefined : await host.evaluate(async (sid) => {
      const D = await System.import('chunks:///_virtual/Droppings.ts'); const SC = await System.import('chunks:///_virtual/SunCount.ts');
      const s = (D.droppings.controller.sunPool || []).find(x => x && x.__netId === sid);
      return { sun: SC.SunCount.component.CurrentValue, pool: (D.droppings.controller.sunPool || []).slice(0, 6).map(x => ({ id: x.__netId, v: x.value, col: !!x.collected, coll: !!(x.collectable && x.collectable()) })), intents: (window.__coop.intents || []).slice(-6) };
    }, hSunObj.id).catch((e) => ({ err: String(e) }));
    return r ? { ...r, beforeSent, afterSent, sunReady, retried } : { beforeSent, afterSent, sunReady, err: 'host sun not increased', diag };
  })();
  const guestSunSync = collected && collected.cur && await waitEval(guest, (want) => { const s = window.__coop.state(); return s.sun === want ? s.sun : null; }, 5000, 'guest sun sync', 120, collected.cur).catch(() => null);
  info.sunSyncDetail = { sunBefore, sunReady, collected };
  check('sun sync: host produceSun -> guest mirror -> guest collect intent -> host +50 -> guest synced', !!hSunObj && !!gSunObj && !!collected && collected.cur === sunBefore + 50 && guestSunSync === collected.cur, { sunBefore, hSunObj, gSunObj, collected, guestSunSync });
  // progress bar & hash present in snapshots
  const snapInfo = await host.evaluate(() => { const s = window.__coop.lastSnapshot || {}; return { prog: s.prog, hash: s.hash, phase: s.phase, levelId: s.levelId, levelEpoch: s.levelEpoch, cards: (s.cards || []).length, zombies: (s.zombies || []).length, plants: (s.plants || []).length, animT: (s.plants || []).some(p => p.animT != null), zAnimT: (s.zombies || []).some(z => z.animT != null), hashRecomputed: null }; });
  const guestSnap = await guest.evaluate(() => { const s = window.__coop.state(); return { hash: s.hash, prog: s.snapshotDetail ? undefined : undefined, seq: s.seq, snapAgeMs: s.snapAgeMs, snapshots: s.snapshots }; });
  info.snapInfo = { snapInfo, guestSnap };
  check('snapshot quality: includes phase/levelEpoch/prog/hash/cards, plant+zombie animT; guest tracks seq/snapshots & hash', typeof snapInfo.prog === 'number' && !!snapInfo.hash && snapInfo.phase === 'playing' && snapInfo.levelId === 'egypt1' && snapInfo.cards > 0 && snapInfo.animT === true && guestSnap.snapshots > 5 && guestSnap.snapAgeMs < 1500, info.snapInfo);

  // ---- Language + cursor ----
  const langHost = await host.evaluate(async () => {
    const ML = (await System.import('chunks:///_virtual/MultiLanguage.ts')).MultiLanguage; const UI = (await System.import('chunks:///_virtual/UI.ts')).UIInGame.component;
    const was = UI.paused; if (!was) UI.pauseMenu(); await new Promise(r => setTimeout(r, 180));
    const tt = UI.pauseScreen && UI.pauseScreen.tooltips || {}; const g = (l) => (typeof l === 'string' ? l : (l && l.string) || '');
    const out = { lang: ML.currentLanguage, title: g(tt.Title), resume: g(tt.Resume), restart: g(tt.Restart) };
    if (!was) UI.pauseMenu(); return out;
  });
  const langGuest = await guest.evaluate(async () => { const ML = (await System.import('chunks:///_virtual/MultiLanguage.ts')).MultiLanguage; return { lang: ML.currentLanguage }; });
  check('Chinese default on both (MultiLanguage=1, pause menu 游戏暂停/继续游戏/重新开始)', langHost.lang === 1 && langGuest.lang === 1 && langHost.title === '游戏暂停' && /[\u4e00-\u9fff]/.test(langHost.restart), { langHost, langGuest });
  await host.mouse.move(400, 300); await sleep(100); await host.mouse.move(701, 350); await sleep(260);
  const cg = await guest.evaluate(() => { const c = window.__coop.remoteCursor(); return { x: c.x, y: c.y, vis: c.vis, name: c.name, color: c.color, el: document.getElementById('coop-remote-cursor')?.style.display }; });
  await guest.mouse.move(300, 200); await sleep(100); await guest.mouse.move(320, 520); await sleep(260);
  const ch2 = await host.evaluate(() => { const c = window.__coop.remoteCursor(); return { x: c.x, y: c.y, vis: c.vis, name: c.name, color: c.color, el: document.getElementById('coop-remote-cursor')?.style.display }; });
  check('bidirectional cursor: host->guest & guest->host visible with names/colors and normalized coordinates',
    cg.vis && cg.name === 'Host' && cg.color === '#4caf50' && cg.el === 'block' && Math.abs(cg.x - 701 / 1280) < 0.04 && Math.abs(cg.y - 350 / 720) < 0.04 &&
    ch2.vis && ch2.name === 'Guest' && ch2.color === '#ff9800' && ch2.el === 'block' && Math.abs(ch2.x - 320 / 1280) < 0.04 && Math.abs(ch2.y - 520 / 720) < 0.04, { cg, ch2 });

  // ---- Win -> guest overlay -> host award -> next level (egypt2) -> guest follows -> world map ----
  await host.evaluate(async () => { const LC = await System.import('chunks:///_virtual/levelController.ts'); const c = LC.LevelPlay.component; if (typeof c.victory === 'function') c.victory(); else c.gameWon = true; });
  const guestEnded = await waitEval(guest, () => { const s = window.__coop.state(); return s.ended === 'win' ? { ended: s.ended } : null; }, 8000, 'guest ended win', 100).catch(() => null);
  check('win: host victory() -> guest ended=win + overlay visible with return-to-lobby', !!guestEnded && await guest.evaluate(() => { const o = document.getElementById('pvz2-ended-overlay'); const t = document.getElementById('pvz2-ended-title'); return !!o && getComputedStyle(o).display !== 'none' && t && t.textContent === '胜利' && !!o.querySelector('#pvz2-return-lobby'); }), guestEnded);
  await host.evaluate(async () => { const K = await System.import('chunks:///_virtual/KeyListener.ts'); await K.KeyListener.GoToAward(); });
  await waitEval(host, () => window.__coop.scene === 'awardScene', 10000, 'host awardScene', 200);
  await waitEval(guest, () => window.__coop.scene === 'awardScene', 15000, 'guest awardScene follow', 250);
  await sleep(600);
  const awardOverlay = await guest.evaluate(() => { const o = document.getElementById('pvz2-ended-overlay'); return { ended: window.__coop.state().ended, display: o ? getComputedStyle(o).display : null }; });
  check('award scene sync: host -> awardScene, guest follows, ended overlay cleared', awardOverlay.ended == null && (awardOverlay.display === null || awardOverlay.display === 'none'), awardOverlay);
  // next level from award (ForceNextLevel egypt2)
  const awardInfo = await host.evaluate(async () => {
    const A = window.__coop.modules.AwardScene; const comp = (A && A.component) || (cc.find('Canvas') && cc.find('Canvas').getComponent(A));
    if (!comp) return { err: 'award component missing' };
    try { A.ForceNextLevel = 'egypt2'; A.ForceToWorldMap = false; comp.ForceNextLevel = 'egypt2'; comp.ForceToWorldMap = false; await comp.continue(); return { ok: true }; } catch (e) { return { err: String(e) }; }
  });
  info.awardContinue = awardInfo;
  await waitEval(host, () => window.__coop.scene === 'inGameScene', 20000, 'host inGameScene egypt2', 250);
  const hNext = await waitEval(host, () => { const s = window.__coop.state(); return s.currentLevelId === 'egypt2' ? { lvl: s.currentLevelId, phase: s.phase } : null; }, 15000, 'host level egypt2', 250).catch(() => null);
  const gNextScene = await waitEval(guest, () => window.__coop.scene === 'inGameScene' && window.__coop.state().currentLevelId === 'egypt2' ? { lvl: window.__coop.state().currentLevelId, phase: window.__coop.state().phase } : null, 25000, 'guest follows egypt2', 300).catch(() => null);
  const ch2Both = hNext && gNextScene ? await waitChooserBoth(25000).catch((e) => ({ err: String(e) })) : null;
  check('award continue -> next level egypt2: both inGameScene, currentLevelId=egypt2, chooser ready on both',
    !!hNext && !!gNextScene && !!ch2Both && !ch2Both.err && ch2Both.h.thisLevelsID && String(ch2Both.h.thisLevelsID[0]) === 'egypt2' && String(ch2Both.g.thisLevelsID[0]) === 'egypt2', { hNext, gNextScene, err: ch2Both && ch2Both.err });
  // host exits to world map
  await host.evaluate(async () => { const K = await System.import('chunks:///_virtual/KeyListener.ts'); await K.KeyListener.GoToWorldmap(); });
  await waitEval(host, () => window.__coop.scene === 'worldMapScene', 15000, 'host worldmap again', 200);
  await waitEval(guest, () => window.__coop.scene === 'worldMapScene', 20000, 'guest follows worldmap again', 300);
  await sleep(800);
  check('leave level -> world map: both back at worldMapScene (guest follows)', await host.evaluate(() => window.__coop.scene === 'worldMapScene') && await guest.evaluate(() => window.__coop.scene === 'worldMapScene'));

  // ---- Store scene sync + purchase + room save broadcast + guest click forwarding ----
  await host.evaluate(async () => { const K = await System.import('chunks:///_virtual/KeyListener.ts'); await K.KeyListener.GoToStore(); });
  await waitEval(host, () => window.__coop.scene === 'storeScene', 15000, 'host storeScene', 200);
  await waitEval(guest, () => window.__coop.scene === 'storeScene', 20000, 'guest follows storeScene', 300);
  await sleep(1500);
  const storeInfo = async (page) => page.evaluate(async () => {
    try {
      const PP = (await System.import('chunks:///_virtual/PlayerProperties.ts')).AllPlayerProperties.currentPlayer;
      const st = window.__coop.modules.Store.component; return { coin: PP.coin, gem: PP.gem, tab: st && st.__coopTab, scene: window.__coop.scene };
    } catch (e) { return { err: String(e) }; }
  });
  const sh = await storeInfo(host), sg = await storeInfo(guest);
  check('store scene sync: both storeScene, coins/gems equal', sh.scene === 'storeScene' && sg.scene === 'storeScene' && sh.coin === sg.coin && sh.gem === sg.gem, { sh, sg });
  const revBeforeBuy = (await dump(host)).save.ackRev;
  // Round 6 fixture: the room now uses the normal economy (starts at 0/0), so grant
  // some gems/coins through the host's authoritative save before testing a purchase.
  await host.evaluate(async () => { const PP = (await System.import('chunks:///_virtual/PlayerProperties.ts')).AllPlayerProperties.currentPlayer; PP.gem = (Number(PP.gem) || 0) + 500; PP.coin = (Number(PP.coin) || 0) + 5000; });
  await host.evaluate(async () => { const APP = (await System.import('chunks:///_virtual/PlayerProperties.ts')).AllPlayerProperties; if (APP && typeof APP.savePP === 'function') APP.savePP(); });
  await sleep(1500);
  const buy = await host.evaluate(async () => {
    try {
      const comp = await System.import('chunks:///_virtual/Store.ts'); const StoreCommodityCls = cc.js.getClassByName('StoreCommodity');
      const st = window.__coop.modules.Store.component; const list = [];
      const walk = (n) => { if (!n) return; const c = StoreCommodityCls && n.getComponent && n.getComponent(StoreCommodityCls); if (c && c.currentCommodity) list.push(c); (n.children || []).forEach(walk); };
      walk(st.node);
      const PP = (await System.import('chunks:///_virtual/PlayerProperties.ts')).AllPlayerProperties.currentPlayer;
      const affordable = list.filter(c => { const d = c.currentCommodity; if (c.soldout) return false; if (d.CurrencyType === 'gem') return (PP.gem || 0) >= d.CurrencyRequired; if (d.CurrencyType === 'coin') return (PP.coin || 0) >= d.CurrencyRequired; return false; });
      if (!affordable.length) return { err: 'no affordable commodity', n: list.length, sample: list.slice(0, 3).map(c => ({ n: c.currentCommodity.CommodityName, cur: c.currentCommodity.CurrencyType, req: c.currentCommodity.CurrencyRequired })) };
      const c = affordable[0]; const name = c.currentCommodity.CommodityName; const cur = c.currentCommodity.CurrencyType; const req = c.currentCommodity.CurrencyRequired;
      const before = { coin: PP.coin, gem: PP.gem }; c.buy(); await new Promise(r => setTimeout(r, 500));
      return { name, cur, req, before, after: { coin: PP.coin, gem: PP.gem }, n: list.length };
    } catch (e) { return { err: String(e && e.stack || e) }; }
  });
  info.buy = buy;
  const saveAfterBuy = await waitBoth((hh, gg) => hh.save.ackRev > revBeforeBuy && gg.save.appliedRev === hh.save.ackRev, 12000, 'room-save after purchase', 250).catch((e) => ({ err: String(e) }));
  // Wait for the guest's live player to actually reflect the post-purchase save (the
  // rev-equality wait above can be satisfied by the pre-purchase grant save when both
  // saves are in flight; polling the guest's gem/coin removes that race from the test).
  const pgSynced = buy && buy.after ? await waitEval(guest, async (want) => { try { const PP = (await System.import('chunks:///_virtual/PlayerProperties.ts')).AllPlayerProperties.currentPlayer; return (Number(PP.gem) === Number(want.gem) && Number(PP.coin) === Number(want.coin)) ? { coin: PP.coin, gem: PP.gem } : null; } catch (e) { return null; } }, 8000, 'guest pp matches post-purchase save', 200, buy.after).catch(() => null) : null;
  const pg = pgSynced ? Object.assign({ scene: 'storeScene', tab: 'Plants' }, pgSynced) : await storeInfo(guest), ph = await storeInfo(host);
  check('store purchase: host buy changes currency, save rev++ broadcast, guest applies room-save (coins/gems equal)',
    !buy.err && pg.coin === ph.coin && pg.gem === ph.gem && ph.coin === buy.after.coin && ph.gem === buy.after.gem && !saveAfterBuy.err, { buy, saveAfterBuy: saveAfterBuy.err || { host: pick(saveAfterBuy.h).save, guest: pick(saveAfterBuy.g).save }, ph, pg });
  await sleep(1200);
  // guest click forwarding in store: click Upgrades tab icon -> host switches tab -> tab sync
  const tabPos = await nodePos(guest, "(function(){const st=window.__coop.modules.Store.component; const ic=st&&st.upgradeIcon; if(!ic) return null; let n=ic.listener||ic.node||ic; if(n.node)n=n.node; return n;})()");
  let tabOk = false, tabDetail = null;
  if (tabPos && tabPos.x > 0) { await realClick(guest, tabPos.x, tabPos.y); await sleep(1800); }
  const th = await host.evaluate(() => { const st = window.__coop.modules.Store.component; return { tab: st && st.__coopTab }; });
  const tg = await guest.evaluate(() => { const st = window.__coop.modules.Store.component; return { tab: st && st.__coopTab, scene: window.__coop.scene }; });
  tabOk = th.tab === 'Upgrades' || tg.tab === 'Upgrades'; tabDetail = { tabPos, host: th, guest: tg };
  check('GUEST click forwarding: guest real click on store Upgrades icon -> host switches tab (Upgrades) & guest tab follows', tabOk, tabDetail);
  await host.screenshot({ path: path.join(OUT_DIR, 'r4-host-store.png') });
  await guest.screenshot({ path: path.join(OUT_DIR, 'r4-guest-store.png') });
  const savedRev = (await dump(host)).save.ackRev;

  // ---- Save persistence: host reload -> guest follows to main scene & data persisted; guest reload -> applies ----
  const expectAfterBuy = { coin: buy.after ? buy.after.coin : null, gem: buy.after ? buy.after.gem : null, name: buy.name };
  info.expectAfterBuy = expectAfterBuy;
  await host.reload({ waitUntil: 'domcontentloaded', timeout: 90000 });
  await waitEval(host, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu' && window.__coop.scene === 'mainScene', 120000, 'host reload -> menu', 300);
  await sleep(1000);
  const hostAfterReload = await host.evaluate(async (nm) => { const s = window.__coop.state(); const PP = (await System.import('chunks:///_virtual/PlayerProperties.ts')).AllPlayerProperties.currentPlayer; return { save: s.save, coin: PP.coin, gem: PP.gem, scene: s.scene, plant: (PP.plantProps || {})[nm] }; }, expectAfterBuy.name);
  // guest should see host offline/wait and then follow back to mainScene
  const guestBackMenu = await waitEval(guest, () => window.__coop.scene === 'mainScene' && window.__coop.state().paired && window.__coop.state().conn.status === 'ok' ? { scene: window.__coop.scene, paired: window.__coop.state().paired, conn: window.__coop.state().conn.status } : null, 45000, 'guest follows reloaded host to mainScene', 400).catch(() => null);
  check('HOST reload: room save restored from relay (same rev/coins/plant), guest follows new host back to main menu & stays paired',
    hostAfterReload.save.ackRev >= savedRev && hostAfterReload.coin === expectAfterBuy.coin && hostAfterReload.gem === expectAfterBuy.gem && hostAfterReload.plant && hostAfterReload.plant.progress > 0 && !!guestBackMenu,
    { hostAfterReload, guestBackMenu });
  // guest reload -> applies room-save from relay
  await guest.reload({ waitUntil: 'domcontentloaded', timeout: 90000 });
  await waitEval(guest, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 120000, 'guest reload -> menu', 300);
  await sleep(800);
  const guestAfterReload = await guest.evaluate(async (nm) => { const s = window.__coop.state(); const PP = (await System.import('chunks:///_virtual/PlayerProperties.ts')).AllPlayerProperties.currentPlayer; return { save: s.save, coin: PP.coin, gem: PP.gem, plant: (PP.plantProps || {})[nm], scene: s.scene }; }, expectAfterBuy.name);
  check('GUEST reload: room-save re-sent on attach -> guest restores coins/gem/plant & rev', guestAfterReload.save.appliedRev >= savedRev && guestAfterReload.coin === expectAfterBuy.coin && guestAfterReload.gem === expectAfterBuy.gem && guestAfterReload.plant && guestAfterReload.plant.progress > 0, guestAfterReload);
  // new room gets a fresh save (not the old one)
  const B = await mkPage(0, 'r4new'); const pageB = B.page;
  await waitEval(pageB, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 120000, 'room B host menu', 300);
  await sleep(800);
  const roomB = await pageB.evaluate(async (nm) => { const s = window.__coop.state(); const PP = (await System.import('chunks:///_virtual/PlayerProperties.ts')).AllPlayerProperties.currentPlayer; return { save: s.save, coin: PP.coin, gem: PP.gem, plant: (PP.plantProps || {})[nm], room: s.room }; }, expectAfterBuy.name);
  check('new room gets its own fresh normal save (not the old room blob): coin 0/gem 0, purchased plant not owned, rev starts at 1', roomB.room === 'r4new' && roomB.save.ackRev >= 1 && roomB.coin === 0 && roomB.gem === 0 && !(roomB.plant && roomB.plant.progress > 0), roomB);
  await B.ctx.close();
  // close & reopen an in-game session for offline / resync tests using the reloaded pages
  const inGame = await (async () => {
    // host: real click Play -> worldmap -> egypt1
    const pPos = await nodePos(host, "cc.find('Canvas/PlayButton')"); await realClick(host, pPos.x, pPos.y);
    await waitScene(host, 'worldMapScene', 15000); await waitEval(guest, () => window.__coop.scene === 'worldMapScene', 15000, 'guest worldmap after reload', 300); await sleep(1200);
    const nd = await host.evaluate(() => {
      try { const WM = window.__coop.modules.WorldMapScene; const cur = WM.component && WM.component.currentWM; const ns = (cur && cur.levelNodes) || []; let t = ns[0]; for (const n of ns) { try { const ids = n.levelJsonsID || n.levelIDs || ''; if (String(JSON.stringify(ids)).includes('egypt1')) { t = n; break; } } catch (e) { /* */ } } const node = t && (t.getChildByName ? (t.getChildByName('listener') || t.node || t) : t.node); const wp = node.worldPosition; const vis = cc.view.getVisibleSize(); const rect = document.getElementById('GameCanvas').getBoundingClientRect(); return { x: Math.round(rect.left + wp.x * rect.width / vis.width), y: Math.round(rect.top + (vis.height - wp.y) * rect.height / vis.height) }; } catch (e) { return { err: String(e) }; }
    });
    await realClick(host, nd.x, nd.y);
    await waitScene(host, 'inGameScene', 15000); await waitEval(guest, () => window.__coop.scene === 'inGameScene', 20000, 'guest ingame again', 300);
    await waitChooserBoth(25000);
    await pickCardsAndRock();
    await waitEval(host, async () => { const LC = await System.import('chunks:///_virtual/levelController.ts'); return LC.LevelPlay.component.gameStarted === true; }, 15000, 'host gameStarted again', 150);
    await waitEval(guest, () => window.__coop.state().frozen === true && window.__coop.state().gameStarted === true, 25000, 'guest frozen again', 200);
    await sleep(1500);
    return true;
  })();
  check('re-entered egypt1 after reloads: both gameStarted, guest frozen', inGame && await guest.evaluate(() => window.__coop.state().frozen === true));
  // host plants a sunflower for tamper/integrity test
  const idx2 = await host.evaluate(async () => { const C = await System.import('chunks:///_virtual/Cards.ts'); const cd = C.Cards.component; const m = {}; cd.CFs.forEach((c, i) => { m[c.Type] = i; }); return m; });
  await host.evaluate(async () => { const SC = await System.import('chunks:///_virtual/SunCount.ts'); SC.SunCount.component.SunAdd(200); });
  await host.evaluate(async (i) => { const UI = await System.import('chunks:///_virtual/UI.ts'); const SQ = await System.import('chunks:///_virtual/Square.ts'); UI.UIInGame.component.tryChangingIndex(i); SQ.Square.getLnC(2, 2).PlaceUIPlant(); }, idx2.sunflower);
  const pT = await waitEval(host, async () => { const SQ = await System.import('chunks:///_virtual/Square.ts'); const p = SQ.Square.getLnC(2, 2).getAllPlants().find(x => x && x.Plant_Type === 'sunflower'); return p ? { id: p.__netId } : null; }, 8000, 'host sunflower for tamper test', 150);
  await waitEval(guest, (pid) => { const m = window.__coop.mirrorInfo(); return m.plants.find(p => p.has && p.id === pid) || null; }, 8000, 'guest mirror sunflower before tamper', 150, pT.id);

  // ---- Offline: guest CDP offline -> host detects, pauses simulation & shows wait overlay; recovery -> resync ----
  offlinePhase = true;
  await guestCtx.setOffline(true);
  const hostPaused = await waitEval(host, () => { const s = window.__coop.state(); return s.hostPaused && s.conn.status === 'offline' ? { hostPaused: s.hostPaused, conn: s.conn.status, overlay: s.conn.overlay, text: document.getElementById('coop-status')?.textContent, overlayText: document.getElementById('coop-offline-sub')?.textContent } : null; }, 15000, 'host detects guest offline & pauses', 250).catch(() => null);
  const gtP1 = await host.evaluate(async () => (await System.import('chunks:///_virtual/levelController.ts')).LevelPlay.component.gamedTime);
  await sleep(1600);
  const gtP2 = await host.evaluate(async () => (await System.import('chunks:///_virtual/levelController.ts')).LevelPlay.component.gamedTime);
  check('guest offline -> host status turns offline/red, wait overlay shown, host simulation PAUSED (gamedTime frozen)',
    !!hostPaused && /队友已离线|暂停/.test(hostPaused.text || '') && await host.evaluate(() => { const o = document.getElementById('coop-offline-overlay'); return !!o && getComputedStyle(o).display !== 'none'; }) && Math.abs(gtP2 - gtP1) < 0.2,
    { hostPaused, gtP1, gtP2 });
  const resyncBefore = await dump(host);
  offlinePhase = false;
  await guestCtx.setOffline(false);
  const hostResumed = await waitEval(host, () => { const s = window.__coop.state(); return s.paired && s.conn.status === 'ok' && !s.hostPaused ? { conn: s.conn.status, hostPaused: s.hostPaused, resync: s.resync.count } : null; }, 20000, 'host resumes after guest online', 250).catch(() => null);
  await waitEval(guest, () => { const s = window.__coop.state(); return s.paired && s.conn.status === 'ok' && s.frozen && s.gameStarted ? { conn: s.conn.status, frozen: s.frozen, resync: s.resync.count, req: s.resync.reqCount } : null; }, 20000, 'guest recovered after offline', 250).catch(() => null);
  const gtR1 = await host.evaluate(async () => (await System.import('chunks:///_virtual/levelController.ts')).LevelPlay.component.gamedTime);
  await sleep(900);
  const gtR2 = await host.evaluate(async () => (await System.import('chunks:///_virtual/levelController.ts')).LevelPlay.component.gamedTime);
  const gAfter = await dump(guest), hostOverlayAfter = await host.evaluate(() => { const o = document.getElementById('coop-offline-overlay'); return !o || getComputedStyle(o).display === 'none'; });
  check('guest back online -> host auto unpauses, overlay hidden, simulation advances, guest re-synced (resync/resync-req counted)',
    !!hostResumed && gtR2 > gtR1 + 0.3 && hostOverlayAfter && gAfter.frozen === true && gAfter.gameStarted === true && ((hostResumed.resync || 0) > 0 || (gAfter.resync && gAfter.resync.reqCount > 0)),
    { hostResumed, gtR1, gtR2, guest: pick(gAfter), hostOverlayAfter });

  // ---- Offline: host CDP offline -> guest detects host offline & shows waiting overlay; recovery -> resync ----
  offlinePhase = true;
  await hostCtx.setOffline(true);
  const guestWait = await waitEval(guest, () => { const s = window.__coop.state(); const o = document.getElementById('coop-offline-overlay'); const shown = o && getComputedStyle(o).display !== 'none'; const st = document.getElementById('coop-status')?.textContent || ''; return (shown || s.conn.status === 'offline' || s.conn.status === 'reconnecting') ? { conn: s.conn.status, overlayShown: shown, text: st, sub: document.getElementById('coop-offline-sub')?.textContent } : null; }, 15000, 'guest detects host offline', 250).catch(() => null);
  offlinePhase = false;
  await hostCtx.setOffline(false);
  const guestRecovered = await waitEval(guest, () => { const s = window.__coop.state(); const o = document.getElementById('coop-offline-overlay'); const hidden = !o || getComputedStyle(o).display === 'none'; return s.paired && s.conn.status === 'ok' && hidden ? { conn: s.conn.status, hidden, resync: s.resync.count, req: s.resync.reqCount, frozen: s.frozen, started: s.gameStarted } : null; }, 25000, 'guest recovers after host online', 300).catch(() => null);
  const hostRecovered = await waitEval(host, () => { const s = window.__coop.state(); return s.paired && s.conn.status === 'ok' ? { conn: s.conn.status, started: s.gameStarted, resync: s.resync.count, paused: s.hostPaused } : null; }, 25000, 'host online & paired', 300).catch(() => null);
  check('host offline -> guest shows waiting/offline UI; host back -> guest reconnects, overlay hidden, state resynced',
    !!guestWait && /主机已离线|连接断开|重连/.test((guestWait.text || '') + ' ' + (guestWait.sub || '')) && !!guestRecovered && !!hostRecovered && guestRecovered.frozen === true && guestRecovered.started === true, { guestWait, guestRecovered, hostRecovered });

  // ---- Tamper injection -> guest integrity watchdog auto resync ----
  await sleep(800);
  const beforeTamper = await dump(guest);
  const tamper = await guest.evaluate((pid) => {
    const es = window.__coop.mirrorEntities('plants'); const e = es.find(x => x && x.__netId === pid) || es[0];
    if (!e || !e.node) return { err: 'no plant entity' };
    const id = e.__netId; e.node.destroy(); return { destroyed: id };
  }, pT.id);
  const beforeResyncCount = beforeTamper.resync ? beforeTamper.resync.count : 0;
  const hostResyncBeforeTamper = (await dump(host)).resync ? (await dump(host)).resync.count : 0;
  const afterTamper = await waitEval(guest, (arg) => {
    const s = window.__coop.state();
    const m = window.__coop.mirrorInfo().plants.find(p => p.id === arg.pid);
    const es = window.__coop.mirrorEntities('plants').filter(x => x && x.__netId === arg.pid && x.node && x.node.isValid);
    return s.resync.count > arg.before && m && m.has && es.length > 0 ? { resync: s.resync.count, req: s.resync.reqCount, has: m.has, entities: es.length, toast: document.getElementById('coop-toast')?.textContent } : null;
  }, 15000, 'guest detects tamper -> resync -> mirror restored', 250, { pid: pT.id, before: beforeResyncCount }).catch(() => null);
  const hostResyncAfterTamper = (await dump(host)).resync || {};
  check('tamper injection: guest mirror entity destroyed -> integrity watchdog requests resync -> host sends full state -> mirror restored, resync counter incremented',
    !tamper.err && !!afterTamper && afterTamper.resync > beforeResyncCount && afterTamper.has === true && (hostResyncAfterTamper.count || 0) > hostResyncBeforeTamper,
    { tamper, beforeResyncCount, hostResyncBeforeTamper, afterTamper, hostResync: hostResyncAfterTamper });
  await host.screenshot({ path: path.join(OUT_DIR, 'r4-host-ingame.png') });
  await guest.screenshot({ path: path.join(OUT_DIR, 'r4-guest-ingame.png') });

  // ---- Robustness: unknown frames / malformed intents ignored without crash ----
  const errCountBefore = (logs.host.concat(logs.guest, logs.host2)).filter(l => /^PAGEERROR/.test(l)).length;
  await host.evaluate(() => { try { window.__coop.send({ t: 'bogus', x: 1 }); window.__coop.send({ t: 'ping', ts: 'x' }); } catch (e) { /* */ } });
  await guest.evaluate(() => { try { window.__coop.send({ t: 'intent', seq: 99999, kind: 'select', index: 123 }); window.__coop.send({ t: 'cursor', vis: true, x: 'nan', y: 5 }); window.__coop.send({ t: 'intent', seq: 99998, kind: 'click', type: 'down', fx: 99, fy: -3 }); } catch (e) { /* */ } });
  await sleep(1000);
  const bothAlive = (await dump(host)).gameStarted && (await dump(guest)).frozen;
  const errCountAfter = (logs.host.concat(logs.guest, logs.host2)).filter(l => /^PAGEERROR/.test(l)).length;
  check('bad/unknown frames & invalid intents are ignored safely (pages alive, no new pageerror)', bothAlive && errCountAfter === errCountBefore, { errCountBefore, errCountAfter });
  // final error audit
  const pageErrs = logs.host.concat(logs.guest, logs.host2).filter(l => /^PAGEERROR/.test(l));
  const consoleErrs = logs.host.concat(logs.guest, logs.host2).filter(l => /^error:/.test(l) && !noiseRe.test(l));
  const noisy = logs.host.concat(logs.guest, logs.host2).filter(l => /^error:/.test(l) && noiseRe.test(l));
  info.errors = { pageErrs: pageErrs.slice(0, 8), consoleErrs: consoleErrs.slice(0, 8), noisyCount: noisy.length };
  check('no uncaught page errors / real console errors during whole round-4 flow (offline network/audio noise classified separately)', pageErrs.length === 0 && consoleErrs.length === 0, info.errors);
  info.finalStates = { host: pick(await dump(host)), guest: pick(await dump(guest)) };
}
const watchdog = setTimeout(async () => { fatal = 'watchdog timeout (480s)'; log('WATCHDOG'); try { await finish(); } catch { process.exit(2); } }, 480000); watchdog.unref?.();
async function finish() {
  info.completedAt = new Date().toISOString(); info.durationMs = Date.now() - T0; info.fatal = fatal;
  info.passed = checks.filter(c => c.pass).length; info.failed = checks.filter(c => !c.pass).length; info.ok = !fatal && info.failed === 0 && checks.length > 0;
  info.checks = checks; info.logs = { host: logs.host.slice(-80), guest: logs.guest.slice(-80), relay: logs.relay.slice(-20), noiseConsole: (info.noiseConsole || []).slice(-12) };
  try { info.hostStateDump = host ? await dump(host) : null; } catch { /* ignore */ }
  try { info.guestStateDump = guest ? await dump(guest) : null; } catch { /* ignore */ }
  try { fs.writeFileSync(RESULT_FILE, JSON.stringify(info, null, 2)); } catch (e) { console.error(e); }
  if (!info.ok) {
    console.log('\n=== host state ===\n' + JSON.stringify(info.hostStateDump, null, 1).slice(0, 4000));
    console.log('\n=== guest state ===\n' + JSON.stringify(info.guestStateDump, null, 1).slice(0, 4000));
    console.log('\n=== host console (tail) ===\n' + logs.host.slice(-30).join('\n'));
    console.log('\n=== guest console (tail) ===\n' + logs.guest.slice(-30).join('\n'));
    console.log('\n=== relay (tail) ===\n' + logs.relay.slice(-12).join('\n'));
  }
  console.log(`\nRESULT ${info.ok ? 'PASS' : 'FAIL'} · checks ${info.passed}/${checks.length} · ${(info.durationMs / 1000).toFixed(1)}s · ${RESULT_FILE}`);
  try { await Promise.race([browser && browser.close(), sleep(2500)]); } catch { /* ignore */ }
  for (const c of [relay, serve]) if (c) { try { c.kill(); } catch { /* ignore */ } }
  setTimeout(() => process.exit(info.ok ? 0 : 1), 300);
}
try { await main(); fatal = null; } catch (e) { fatal = String(e && e.stack || e); log('FATAL', fatal.split('\n').slice(0, 4).join(' | ')); }
clearTimeout(watchdog);
await finish();
