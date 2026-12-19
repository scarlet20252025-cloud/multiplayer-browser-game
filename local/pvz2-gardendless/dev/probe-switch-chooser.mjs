// Round-6 end-to-end verification (real Edge, standard page shell + host + guest).
// Serves the provisioned private package (index.html with the standard mini-game
// page wrapper #pvz2-shell) and the live coop.js.
//   A) standard page shell: header/nav/players/actions/stage geometry, loading curtain,
//      debug hidden, HUD in panel, no fixed bottom-right buttons, fullscreen toggle
//   B) cursor alignment: different viewport sizes + fullscreen; host's remote cursor
//      element maps guest's canvas fraction through the host canvas rect (not window)
//   C) normal progression save: contract at boot (coin/gem 0, tutorial done, egypt1
//      unlocked, egypt2/w2 locked, currentWM=1); level panel locks locked days
//   D) per-player card selection/placement isolation: guest held card never placed
//      by host clicks; host's own selection untouched by guest card clicks; both
//      players hold different cards and each places their own
//   E) scene sync: host opens almanac/zenGarden/store -> guest follows; guest click
//      forwarding reaches the host in non-game scenes; host returns -> guest follows
// Usage: node local/pvz2-gardendless/dev/verify-round6.mjs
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
const OUT_DIR = path.join(HERE, 'shots');
const RESULT_FILE = path.join(HERE, 'probe-switch-chooser.json');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const T0 = Date.now();
const checks = [];
const logs = { host: [], guest: [], relay: [] };
const info = { startedAt: new Date().toISOString(), timings: {}, extras: { noiseConsole: [], pageErrors: [], consoleErrors: [], badResponses: [] } };
const log = (...a) => console.log(`[${((Date.now() - T0) / 1000).toFixed(1)}s]`, ...a);
function check(name, pass, detail) { checks.push({ name, pass: !!pass, detail: detail === undefined ? null : detail }); log((pass ? 'PASS ' : 'FAIL ') + name + (detail !== undefined ? ' :: ' + JSON.stringify(detail).slice(0, 1400) : '')); }
const noiseRe = /net::ERR|WebSocket connection|Failed to load resource|ERR_INTERNET|ERR_CONNECTION|ERR_NETWORK|ERR_TIMED_OUT|ERR_NAME|\[audio\] load error|AudioContext|play\(\) failed|The play\(\) request|NotSupportedError/i;
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const waitLine = (child, re, ms, label) => new Promise((res, rej) => { let b = ''; const t = setTimeout(() => { cleanup(); rej(new Error('timeout ' + label + ' ' + b.slice(-300))); }, ms); const on = d => { b += d; if (re.test(b)) { cleanup(); res(b); } }; const cleanup = () => { clearTimeout(t); child.stdout.off('data', on); }; child.stdout.on('data', on); child.on('exit', () => { cleanup(); rej(new Error(label + ' exited: ' + b.slice(-300))); }); });
let relay = null, serve = null, browser = null;
const pages = { host: null, guest: null };
let relayPort = 0, servePort = 0;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.bin': 'application/octet-stream', '.cconb': 'application/octet-stream', '.xml': 'application/xml', '.avif': 'image/avif' };
function startStatic() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      try {
        const u = new URL(req.url, 'http://x');
        let f = path.join(PKG, decodeURIComponent(u.pathname));
        if (!f.startsWith(PKG)) { res.writeHead(403); res.end(); return; }
        if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
        fs.readFile(f, (e, b) => { if (e) { res.writeHead(404); res.end('nf'); return; } const ext = path.extname(f).toLowerCase(); res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': 'no-store' }); res.end(b); });
      } catch (e) { res.writeHead(500); res.end(); }
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}
function attach(page, key) {
  page.on('console', m => {
    const t = m.text(); const typ = m.type();
    if (/^\[coop\]/.test(t) || typ === 'error') {
      const line = `${typ}: ${t.slice(0, 300)}`;
      (logs[key] = logs[key] || []).push(line); if (logs[key].length > 400) logs[key].shift();
      if (typ === 'error') { if (noiseRe.test(t)) info.extras.noiseConsole.push({ key, line: line.slice(0, 220) }); else info.extras.consoleErrors.push({ key, line: line.slice(0, 400) }); }
    }
  });
  page.on('pageerror', e => { const msg = String(e && e.stack || e).slice(0, 800); info.extras.pageErrors.push({ key, msg }); log('PAGEERROR', key, msg.slice(0, 300)); });
  page.on('response', r => { try { const st = r.status(); if (st >= 400) { const u = r.url(); if (!noiseRe.test(u)) info.extras.badResponses.push({ key, status: st, url: u.slice(0, 220) }); } } catch { /* ignore */ } });
}
async function mkPage(seat, room, names, viewport) {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage(); attach(page, seat === 0 ? 'host' : 'guest');
  const q = new URLSearchParams({ seat: String(seat), room: room || 'r6', names: names || 'Host|Guest', coopws: `ws://127.0.0.1:${relayPort}/` });
  await page.goto(`http://127.0.0.1:${servePort}/index.html?${q}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  return page;
}
async function dump(page) { try { return await page.evaluate(() => window.__coop ? window.__coop.state() : { noCoop: true }); } catch (e) { return { evalError: String(e) }; } }
async function waitEval(page, fn, ms, label, step = 250, arg) {
  const t0 = Date.now(); let last = null;
  while (Date.now() - t0 < ms) { try { const v = arg === undefined ? await page.evaluate(fn) : await page.evaluate(fn, arg); last = v; if (v) return v; } catch (e) { last = String(e); } await sleep(step); }
  throw new Error('timeout waitEval ' + label + ' (last=' + JSON.stringify(last) + ')');
}
async function realClick(page, x, y) { await page.mouse.move(x, y); await sleep(140); await page.mouse.down(); await sleep(60); await page.mouse.up(); await sleep(160); }
async function canvasRect(page) { return page.evaluate(() => { const c = document.getElementById('GameCanvas'); const r = c.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; }); }
async function realClickFrac(page, fx, fy) { const r = await canvasRect(page); await realClick(page, r.x + r.w * fx, r.y + r.h * fy); }
async function nodeFrac(page, expr) {
  return page.evaluate((code) => {
    let node = null; try { node = (0, eval)(code); } catch (e) { return { err: String(e) }; }
    if (!node) return { err: 'no node' };
    if (node.node) node = node.node;
    try { const wp = node.worldPosition; const vis = cc.view.getVisibleSize(); return { fx: wp.x / vis.width, fy: 1 - wp.y / vis.height, wp: { x: Math.round(wp.x), y: Math.round(wp.y) }, vis: { w: vis.width, h: vis.height } }; } catch (e) { return { err: String(e) }; }
  }, expr);
}
async function clickNode(page, expr) {
  const p = await nodeFrac(page, expr); if (p.err) throw new Error('clickNode ' + expr + ': ' + p.err);
  await realClickFrac(page, p.fx, p.fy); return p;
}
async function waitScene(page, name, ms = 20000) { await waitEval(page, (n) => window.__coop && window.__coop.scene === n, ms, 'scene ' + name + ' on page', 200, name); }
async function gameStartedBoth() {
  await waitEval(pages.host, () => { try { const c = window.__coop.modules.LevelPlay.component; return !!(c && c.gameStarted); } catch { return false; } }, 30000, 'host gameStarted', 250);
  await waitEval(pages.guest, () => window.__coop.state().gameStarted === true && window.__coop.state().frozen === true, 30000, 'guest frozen gameStarted', 250);
}
async function enterEgypt1() {
  // host click Play -> world map -> egypt1 node -> chooser
  const playPos = await nodeFrac(pages.host, "cc.find('Canvas/PlayButton')"); if (playPos.err) throw new Error('PlayButton: ' + playPos.err);
  await realClickFrac(pages.host, playPos.fx, playPos.fy);
  await waitScene(pages.host, 'worldMapScene', 20000);
  await waitEval(pages.guest, () => window.__coop.scene === 'worldMapScene', 20000, 'guest worldmap follow', 250);
  await sleep(1200);
  const wmNode = await pages.host.evaluate(() => {
    try { const WM = window.__coop.modules.WorldMapScene; const comp = WM && WM.component; const wm = comp && comp.currentWM; const ns = (wm && wm.levelNodes) || []; let target = ns[0];
      for (const n of ns) { try { const ids = n.levelJsonsID || n.levelIDs || n.levelName || ''; if (String(JSON.stringify(ids)).includes('egypt1')) { target = n; break; } } catch (e) {} }
      const nd = target && (target.getChildByName ? (target.getChildByName('listener') || target.node || target) : target.node); if (!nd || !nd.worldPosition) return { err: 'no node', n: ns.length };
      return { fx: nd.worldPosition.x / cc.view.getVisibleSize().width, fy: 1 - nd.worldPosition.y / cc.view.getVisibleSize().height, n: ns.length };
    } catch (e) { return { err: String(e) }; }
  });
  if (!wmNode || wmNode.err) throw new Error('egypt1 node pos missing ' + JSON.stringify(wmNode));
  await realClickFrac(pages.host, wmNode.fx, wmNode.fy);
  await waitScene(pages.host, 'inGameScene', 20000);
  await waitEval(pages.guest, () => window.__coop.scene === 'inGameScene', 30000, 'guest inGameScene follow', 250);
  await sleep(1500);
  // chooser: wait both, host picks all seed cards, then Let's Rock
  const chooserInfo = await (async () => {
    const t0 = Date.now(); let last = null;
    while (Date.now() - t0 < 40000) {
      const read = (page) => page.evaluate(async () => { try { const LC = await System.import('chunks:///_virtual/levelController.ts'); const C = await System.import('chunks:///_virtual/Cards.ts'); const c = LC.LevelPlay.component; const cd = C.Cards.component; if (!c || !cd) return null; return { chooseCardMode: !!LC.LevelPlay.chooseCardMode, lvl: c.levelNameString || '', max: cd.maxSlotCount || 0, laid: !!cd.laid, cus: (cd.CUs || []).length, seed: (cd.seedChooser && cd.seedChooser.CFs || []).map(x => x.Type), cfs: (cd.CFs || []).map(x => x.Type), started: !!c.gameStarted }; } catch (e) { return { err: String(e) }; } });
      const h = await read(pages.host), g = await read(pages.guest); last = { h, g };
      if (h && g && h.chooseCardMode && g.chooseCardMode && h.max > 0 && h.laid && g.laid && h.cus >= h.max && g.cus >= g.max && h.seed.length && g.seed.length) break;
      await sleep(400);
    }
    return last;
  })();
  info.enter = { chooserInfo };
  const pick = await pages.host.evaluate(async () => {
    const C = await System.import('chunks:///_virtual/Cards.ts'); const cd = C.Cards.component; const sleepMs = ms => new Promise(r => setTimeout(r, ms)); const errs = [];
    const seedList = (cd.seedChooser && cd.seedChooser.CFs || []).map(x => x.Type);
    for (const tp of seedList) { if (cd.CFs.length >= cd.maxSlotCount) break; try { cd.addCardByPlantTypeFromSeedbank(tp); await sleepMs(320); } catch (e) { errs.push(tp + ': ' + (e && e.message)); } }
    let startable = !!(cd.GameStartable && cd.GameStartable());
    if (!startable) {
      // retry picking missing cards (chooser may still be laying slots out)
      for (let k = 0; k < 12 && !startable; k++) {
        for (const tp of seedList) { if (cd.CFs.length >= cd.maxSlotCount) break; try { cd.addCardByPlantTypeFromSeedbank(tp); } catch (e) { /* ignore */ } await sleepMs(350); }
        startable = !!(cd.GameStartable && cd.GameStartable());
      }
    }
    return { chosen: cd.CFs.map(x => x.Type), errs, startable };
  });
  info.enter.pick = pick;
  info.enter.sceneStates = { host: await dump(pages.host), guest: await dump(pages.guest) };
  log('ENTER', JSON.stringify(info.enter).slice(0, 1800));
  await sleep(600);
  const rock1 = await pages.host.evaluate(async () => { const LC = await System.import('chunks:///_virtual/levelController.ts'); const C = await System.import('chunks:///_virtual/Cards.ts'); const c = LC.LevelPlay.component; const cd = C.Cards.component; let err = null; try { c.letsRock(); } catch (e) { err = String(e && e.stack || e); } return { err, rocked: !!c.rocked, started: !!c.gameStarted, startable: !!(cd.GameStartable && cd.GameStartable()) }; });
  log('ROCK1', JSON.stringify(rock1));
  await sleep(1200);
  const rock2 = await pages.host.evaluate(async () => { const LC = await System.import('chunks:///_virtual/levelController.ts'); const C = await System.import('chunks:///_virtual/Cards.ts'); const c = LC.LevelPlay.component; const cd = C.Cards.component; return { rocked: !!c.rocked, started: !!c.gameStarted, startable: !!(cd.GameStartable && cd.GameStartable()), stateStarted: window.__coop.state().gameStarted, choosing: window.__coop.state().choosing, lvl: c.levelNameString }; });
  log('ROCK2', JSON.stringify(rock2));
  if (!rock2.started) {
    for (let k = 0; k < 8; k++) {
      await sleep(900);
      const dbg = await pages.host.evaluate(async () => { try { const LC = await System.import('chunks:///_virtual/levelController.ts'); const C = await System.import('chunks:///_virtual/Cards.ts'); const c = LC.LevelPlay.component; const cd = C.Cards.component; const st = window.__coop.state(); return { k: true, rocked: !!c.rocked, started: !!c.gameStarted, already: !!c.alreadyReadySetPlant, cfLen: cd.CFs.length, laid: !!cd.laid, guard: st.guardEvents, warn: (st.warnings || []).slice(-4), ccPaused: !!(window.cc && cc.game && cc.game.isPaused && cc.game.isPaused()), dirPaused: !!(window.cc && cc.director && cc.director.isPaused && cc.director.isPaused()), hidden: document.hidden, vis: document.visibilityState, active: !!document.hasFocus() }; } catch (e) { return { err: String(e) }; } });
      log('ROCKDBG' + k, JSON.stringify(dbg).slice(0, 600));
      if (dbg.started) break;
    }
  }
  await gameStartedBoth();
  await sleep(1200);
  return { chooserInfo, pick };
}
async function grantSun(n = 2000) { await pages.host.evaluate(async (amount) => { const SC = await System.import('chunks:///_virtual/SunCount.ts'); try { SC.SunCount.component.SunAdd(amount); } catch (e) { if (SC.SunCount.component.SetSun) SC.SunCount.component.SetSun(amount); } }, n); await sleep(300); }
async function cardSlotIndex(page, plantType) {
  return page.evaluate((tp) => { try { const ui = window.__coop.modules.UI && window.__coop.modules.UI.component; const c = window.__coop.modules.Cards.component; const list = (c && c.CFs || []).map((cf, i) => ({ i, type: cf.isImitater ? 'imitater' : cf.Type })); if (tp) { const hit = list.find(x => x.type === tp || x.type === 'RTID(' + tp + ')'); return hit ? hit.i : -1; } return list; } catch (e) { return { err: String(e) }; } }, plantType);
}
async function uiIndex(page) { return page.evaluate(() => { try { const ui = window.__coop.modules.UI.component; return { index: ui ? ui.index : null, currentCF: ui && ui.currentCF ? (ui.currentCF.Type || null) : null }; } catch (e) { return { err: String(e) }; } }); }
async function cellFrac(page, l, c) { return page.evaluate(({ l, c }) => { try { const m = window.__coop.modules; const p = m.Square.getSquareWorldPosition(l, c, 0.5, 0.5); const vis = cc.view.getVisibleSize(); return { fx: p.x / vis.width, fy: 1 - p.y / vis.height, x: p.x, y: p.y }; } catch (e) { return { err: String(e) }; } }, { l, c }); }
async function cellPlants(page, l, c) { return page.evaluate(({ l, c }) => { try { const m = window.__coop.modules; return m.Square.getLnC(l, c).getAllPlants().filter(p => p && p.__netId != null).map(p => ({ id: p.__netId, type: p.Plant_Type, l: p.lIndex, c: p.cIndex })); } catch (e) { return []; } }, { l, c }); }
async function hostSelection(page) { return page.evaluate(() => { try { return window.__coop.state().selection; } catch (e) { return { err: String(e) }; } }); }

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const prov = spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'provision-pvz2-gardendless.mjs'), '--sync'], { encoding: 'utf8', timeout: 120000 });
  if (prov.status !== 0) throw new Error('provision failed');
  relayPort = await freePort(); servePort = await freePort();
  relay = spawn(process.execPath, [path.join(HERE, 'relay.mjs'), String(relayPort), '--host', '127.0.0.1', '--verbose'], { cwd: HERE });
  await waitLine(relay, /coop relay listening/, 8000, 'relay');
  serve = await startStatic(); servePort = serve.address().port;
  browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--no-proxy-server', '--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
  pages.host = await mkPage(0, 'r16sw', '主机甲|客机乙', { width: 1440, height: 900 });
  pages.guest = await mkPage(1, 'r16sw', '主机甲|客机乙', { width: 1000, height: 760 });
  await Promise.all([waitEval(pages.host, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 180000, 'host boot'), waitEval(pages.guest, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 180000, 'guest boot')]);
  await sleep(700);
  const clickNode = async (page, expr) => { const p = await nodeFrac(page, expr); await realClickFrac(page, p.fx, p.fy); };
  await clickNode(pages.host, "cc.find('Canvas/PlayButton')");
  await waitScene(pages.host, 'worldMapScene', 20000); await waitEval(pages.guest, () => window.__coop.scene === 'worldMapScene', 20000, 'guest wm', 250); await sleep(1200);
  const e1 = await pages.host.evaluate(() => { try { const wm = window.__coop.modules.WorldMapScene.component.currentWM; const ns = wm.levelNodes || []; let t = ns[0]; for (const n of ns) { if (String(n.levelJsonsID || n.levelIDs || n.name || '').includes('egypt1')) { t = n; break; } } const nd = t.getChildByName('listener') || t; const wp = nd.worldPosition; const v = cc.view.getVisibleSize(); return { fx: wp.x / v.width, fy: 1 - wp.y / v.height }; } catch (e) { return { err: String(e) }; } });
  await realClickFrac(pages.host, e1.fx, e1.fy);
  await waitScene(pages.host, 'inGameScene', 20000); await waitEval(pages.guest, () => window.__coop.scene === 'inGameScene', 25000, 'guest inGame', 250); await sleep(1500);
  const waitChooser = async () => { for (let i = 0; i < 120; i++) { const ok = await Promise.all([pages.host, pages.guest].map(p => p.evaluate(() => { try { const LC = window.__coop.modules.LevelPlay; const cd = window.__coop.modules.Cards.component; const c = LC && LC.component; return !!(c && !c.gameStarted && window.__coop.scene === 'inGameScene' && LC.chooseCardMode && cd && cd.maxSlotCount > 0 && cd.laid); } catch (e) { return false; } }))); if (ok[0] && ok[1]) return true; await sleep(400); } return false; };
  await waitChooser();
  const st = (p) => p.evaluate(() => { try { const m = window.__coop.modules; const c = m.LevelPlay.component; const cd = m.Cards.component; const s = window.__coop.state(); return { scene: window.__coop.scene, cur: s.currentLevelId, name: c && c.levelNameString, started: c && c.gameStarted, chooseMode: !!(m.LevelPlay && m.LevelPlay.chooseCardMode), max: cd && cd.maxSlotCount, laid: cd && cd.laid, cf: (cd && cd.CFs || []).length, phase: s.phase, frozen: s.frozen, epochHost: s.hostLevelEpoch, epochGuest: s.sceneSync && s.sceneSync.guestLevelEpoch, sync: s.sceneSync && s.sceneSync.lastAckSeq }; } catch (e) { return { err: String(e) }; } });
  log('BEFORE SWITCH', JSON.stringify({ h: await st(pages.host), g: await st(pages.guest) }));
  // unlock egypt2 in host save (normal progression + room save sync)
  await pages.host.evaluate(async () => { try { const PP = await System.import('chunks:///_virtual/PlayerProperties.ts'); const app = PP.AllPlayerProperties; const cp = app.currentPlayer; cp.levelProps = cp.levelProps || {}; cp.levelProps.egypt1 = Object.assign({ levelID: 'egypt1' }, cp.levelProps.egypt1 || {}, { progress: 2 }); cp.levelProps.egypt2 = Object.assign({ levelID: 'egypt2' }, cp.levelProps.egypt2 || {}, { progress: 1 }); app.savePP(); } catch (e) {} });
  await sleep(1400);
  await pages.host.locator('#coop-level-btn').click(); await sleep(800);
  const e2btn = await pages.host.locator('.coop-level-day[data-level="egypt2"]').isEnabled().catch(() => false);
  log('egypt2 enabled?', e2btn);
  await pages.host.evaluate(() => { window.__dbgBeforeSwitch = (() => { try { const K = window.__coop.modules.KeyListener; const c = window.__coop.modules.LevelPlay.component; return { tween: K.screenColorTweening, gameStarted: c.gameStarted, cpKeys: K.cp ? Object.keys(K.cp).slice(0, 25) : null }; } catch (e) { return String(e); } })(); });
  if (e2btn) { await pages.host.locator('.coop-level-day[data-level="egypt2"]').click(); }
  await sleep(1200);
  log('DBG before', JSON.stringify(await pages.host.evaluate(() => window.__dbgBeforeSwitch)));
  log('DBG after', JSON.stringify(await pages.host.evaluate(() => { try { const K = window.__coop.modules.KeyListener; const c = window.__coop.modules.LevelPlay.component; return { tween: K.screenColorTweening, gameStarted: c.gameStarted, cur: window.__coop.state().currentLevelId, awaiting: window.__coop.state().awaitingNewLc, switchCount: window.__coop.state().switchCount, logs: (window.__coop.logs || []).slice(-18) }; } catch (e) { return String(e); } })));
  for (let i = 0; i < 12; i++) { await sleep(1000); const h = await st(pages.host), g = await st(pages.guest); log('T+' + (i + 1) + 's', JSON.stringify({ h, g })); if (h.cur === 'egypt2' && g.cur === 'egypt2' && h.chooseMode && g.chooseMode && g.laid && h.laid) break; }
  await pages.host.screenshot({ path: path.join(OUT_DIR, 'probe-switch-host.png') });
  await pages.guest.screenshot({ path: path.join(OUT_DIR, 'probe-switch-guest.png') });
  // pick & start on both
  const pick = (page) => page.evaluate(async () => { try { const C = await System.import('chunks:///_virtual/Cards.ts'); const cd = C.Cards.component; const sleep = ms => new Promise(r => setTimeout(r, ms)); for (const tp of ['sunflower', 'peashooter', 'wallnut', 'potatomine']) { if ((cd.CFs || []).length >= cd.maxSlotCount) break; try { cd.addCardByPlantTypeFromSeedbank(tp); } catch (e) {} await sleep(320); } return (cd.CFs || []).map(x => x.Type); } catch (e) { return { err: String(e) }; } });
  // Round 16: HUD 重启本关 while host & guest are BOTH sitting in the native chooser (previously
  // hostRestart was rejected by hostCycleRunning exactly like hostSwitchLevel).
  const beforeR = { h: await st(pages.host), g: await st(pages.guest) };
  await pages.host.locator('#coop-restart-btn').click();
  log('CLICK RESTART IN CHOOSER', JSON.stringify({ hEpoch: beforeR.h.epochHost, gEpoch: beforeR.g.epochGuest }));
  let afterR = null;
  for (let i = 0; i < 40; i++) {
    await sleep(500);
    const h = await st(pages.host), g = await st(pages.guest);
    if (h.cur === 'egypt2' && g.cur === 'egypt2' && h.chooseMode && g.chooseMode && h.laid && g.laid && !h.started && !g.started && h.epochHost !== beforeR.h.epochHost && g.epochGuest === h.epochHost) { afterR = { h, g }; break; }
  }
  log('RESTART IN CHOOSER', JSON.stringify({ before: { hEpoch: beforeR.h.epochHost, gEpoch: beforeR.g.epochGuest }, after: afterR ? { h: { cur: afterR.h.cur, epochHost: afterR.h.epochHost, chooseMode: afterR.h.chooseMode, laid: afterR.h.laid }, g: { cur: afterR.g.cur, epochGuest: afterR.g.epochGuest, chooseMode: afterR.g.chooseMode, laid: afterR.g.laid } } : null }));
  if (!afterR) { log('RESULT FAIL chooser HUD restart did not reload Egypt2 chooser on both sides'); process.exitCode = 1; return; }
  await pick(pages.host); await pick(pages.guest); await sleep(700);
  await pages.host.evaluate(() => { try { const c = window.__coop.modules.LevelPlay.component; if (!c.rocked) c.letsRock(); } catch (e) {} });
  await sleep(6000);
  log('AFTER ROCK', JSON.stringify({ h: await st(pages.host), g: await st(pages.guest) }));
  for (let i = 0; i < 12; i++) {
    const g = await st(pages.guest);
    if (g.started && g.frozen) break;
    log('WAIT+' + (6 + (i + 1) * 2) + 's', JSON.stringify(g));
    await sleep(2000);
  }
  log('FINAL', JSON.stringify({ h: await st(pages.host), g: await st(pages.guest) }));
  const gl = await pages.guest.evaluate(() => (window.__coop && window.__coop.logs || []).slice(-30)).catch(e => ['<evalerr> ' + e]);
  const hl = await pages.host.evaluate(() => (window.__coop && window.__coop.logs || []).slice(-12)).catch(e => ['<evalerr> ' + e]);
  log('GUEST LOGS', JSON.stringify(gl));
  log('HOST LOGS', JSON.stringify(hl));
  await pages.guest.screenshot({ path: path.join(OUT_DIR, 'probe-switch-guest-after.png') });
  const stH = await st(pages.host), stG = await st(pages.guest);
  const ok = !!afterR && stH.scene === 'inGameScene' && stG.scene === 'inGameScene' && stH.cur === 'egypt2' && stG.cur === 'egypt2' && stH.started === true && stG.started === true && stG.frozen === true && info.extras.pageErrors.length === 0;
  log('RESULT ' + (ok ? 'PASS' : 'FAIL') + ' Round16 chooser-switch: host HUD switch Egypt1 -> Egypt2 while in native chooser; guest follows to Egypt2 chooser; host HUD 重启本关 in chooser reloads Egypt2 chooser on both (new epoch); host Let\'s Rock auto-starts guest into same Egypt2 frozen battle', JSON.stringify({ ok, h: { cur: stH.cur, started: stH.started, frozen: stH.frozen }, g: { cur: stG.cur, started: stG.started, frozen: stG.frozen } }));
  if (!ok) process.exitCode = 1;
  log('pageErrors', JSON.stringify(info.extras.pageErrors.slice(0, 5)));
}
try { await main(); } catch (e) { console.error('FATAL', e && e.stack || e); }
finally { try { await browser?.close(); } catch {} try { serve?.close(); } catch {} try { relay?.kill(); } catch {} }
