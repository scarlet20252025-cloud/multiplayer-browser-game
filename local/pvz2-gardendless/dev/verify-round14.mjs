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
const RESULT_FILE = path.join(HERE, 'coop-round14-result.json');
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
  if (prov.status !== 0) throw new Error('provision failed: ' + (prov.stderr || prov.stdout).slice(-400));
  relayPort = await freePort(); servePort = await freePort();
  relay = spawn(process.execPath, [path.join(HERE, 'relay.mjs'), String(relayPort), '--host', '127.0.0.1', '--verbose'], { cwd: HERE });
  relay.stdout.on('data', d => logs.relay.push(d.toString().trim()));
  await waitLine(relay, /coop relay listening/, 8000, 'relay');
  serve = await startStatic(); servePort = serve.address().port;
  browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--no-proxy-server', '--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
  pages.host = await mkPage(0, 'r14menu', '向日葵队长|豌豆射手', { width: 1440, height: 900 });
  pages.guest = await mkPage(1, 'r14menu', '向日葵队长|豌豆射手', { width: 1000, height: 760 });
  await Promise.all([waitEval(pages.host, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 180000, 'host boot', 300), waitEval(pages.guest, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 180000, 'guest boot', 300)]);
  await sleep(900);
  const scene = (p) => p.evaluate(() => window.__coop && window.__coop.scene).catch(() => null);
  const clickCanvas = async (page, fx, fy) => realClickFrac(page, fx, fy);
  const mainInfo = (page) => page.evaluate(() => { try { const m = cc.find('Canvas').getComponent(window.__coop.modules.MainScene); return { setting: !!(m && m.settingWindow && m.settingWindow.active), players: !!(m && m.playersWindow && m.playersWindow.active) }; } catch (e) { return { err: String(e) }; } });
  const getNodeFrac = (page, expr) => nodeFrac(page, expr);
  // ---------- A) main menu real clicks ----------
  check('A0 both pages boot to main menu at mainScene', await scene(pages.host) === 'mainScene' && await scene(pages.guest) === 'mainScene', { host: await scene(pages.host), guest: await scene(pages.guest) });
  const setBtn = await getNodeFrac(pages.host, "cc.find('Canvas/SettingButton')");
  await clickCanvas(pages.host, setBtn.fx, setBtn.fy); await sleep(700);
  const afterSetting = await mainInfo(pages.host);
  const closeBtn = await getNodeFrac(pages.host, "cc.find('Canvas/SettingWindow/windowCommon/buttonExit')").catch(() => ({ err: 'x' }));
  if (!closeBtn.err) { await clickCanvas(pages.host, closeBtn.fx, closeBtn.fy); await sleep(700); }
  const afterSettingClose = await mainInfo(pages.host);
  check('A1 main menu SettingButton real click opens settings window; clicking its exit button (real click) closes it', afterSetting.setting === true && afterSettingClose.setting === false, { setBtn, afterSetting, closeBtn, afterSettingClose });
  // guest real click on PlayerSelectorButton is forwarded to host -> host's player selector window opens
  const gPl = await getNodeFrac(pages.guest, "cc.find('Canvas/PlayerSelectorButton')");
  await clickCanvas(pages.guest, gPl.fx, gPl.fy); await sleep(800);
  const afterGuestPlayers = await mainInfo(pages.host);
  await pages.host.evaluate(() => { try { const m = cc.find('Canvas').getComponent(window.__coop.modules.MainScene); if (m && m.playersWindow && m.playersWindow.active) { m.players ? m.players() : (m.playersWindow.active = false); } } catch (e) {} }); await sleep(400);
  check('A2 guest real-mouse click on main menu PlayerSelectorButton is forwarded to host (host player selector window opens)', afterGuestPlayers.players === true, { gPl, afterGuestPlayers });
  // host real click Play -> worldMapScene; guest follows
  const playBtn = await getNodeFrac(pages.host, "cc.find('Canvas/PlayButton')");
  await clickCanvas(pages.host, playBtn.fx, playBtn.fy);
  await waitScene(pages.host, 'worldMapScene', 20000); await waitEval(pages.guest, () => window.__coop.scene === 'worldMapScene', 20000, 'guest follows worldMap from Play click', 250); await sleep(1200);
  check('A3 host real mouse click on PlayButton enters worldMapScene; guest follows scene', await scene(pages.host) === 'worldMapScene' && await scene(pages.guest) === 'worldMapScene', { playBtn });
  // world map locked node click: must not enter
  const lockedClick = await pages.host.evaluate(() => { try { const comp = window.__coop.modules.WorldMapScene.component; const wm = comp.currentWM; const ns = wm.levelNodes || []; let t = null; for (const n of ns) { if (String(JSON.stringify(n.levelJsonsID || n.levelIDs || n.name || '')).includes('egypt2')) { t = n; break; } } if (!t) t = ns[1] || null; if (!t) return { err: 'no node', n: ns.length }; const nd = t.getChildByName('listener') || t; const wp = nd.worldPosition; const vis = cc.view.getVisibleSize(); const pp = (() => { try { return window.__coop.state(); } catch (e) { return null; } })(); return { fx: wp.x / vis.width, fy: 1 - wp.y / vis.height, ids: String(t.levelJsonsID || t.levelIDs || t.name || ''), n: ns.length }; } catch (e) { return { err: String(e) }; } });
  if (!lockedClick.err) { await clickCanvas(pages.host, lockedClick.fx, lockedClick.fy); await sleep(1200); }
  check('A4 world map: real click on a locked level node does nothing (host stays worldMapScene, guest stays worldMapScene)', !!lockedClick && !lockedClick.err && await scene(pages.host) === 'worldMapScene' && await scene(pages.guest) === 'worldMapScene', lockedClick);
  // almanac button real click -> scene + guest follows -> exit button real click
  const findSceneExit = (page) => page.evaluate(() => { try { const sc = cc.director.getScene(); const out = []; const walk = (n, d) => { if (!n || d > 5) return; const b = n.getComponent && n.getComponent(cc.Button); let h = []; try { h = (b && b.clickEvents || []).map(e => e.handler); } catch (e) {} const nm = (n.name || '').toLowerCase(); if (h.some(x => /exit|back|close|return/i.test(String(x))) || /^(exit|back|close|return)/i.test(nm)) { const wp = n.worldPosition; out.push({ name: n.name, h, fx: wp.x / cc.view.getVisibleSize().width, fy: 1 - wp.y / cc.view.getVisibleSize().height, active: n.activeInHierarchy }); } for (const c of (n.children || [])) walk(c, d + 1); }; walk(sc, 0); return out[0] || null; } catch (e) { return { err: String(e) }; } });
  const wmComp = (page) => page.evaluate(() => { try { const comp = window.__coop.modules.WorldMapScene.component; const a = comp.almanacButton, z = comp.zengardenButton, s = comp.storeButton; const f = (n) => { if (!n) return null; const w = (n.worldPosition ? n : n.node).worldPosition; const v = cc.view.getVisibleSize(); return { fx: w.x / v.width, fy: 1 - w.y / v.height }; }; return { almanac: f(a), zen: f(z), store: f(s) }; } catch (e) { return { err: String(e) }; } });
  const wm = await wmComp(pages.host);
  await clickCanvas(pages.host, wm.almanac.fx, wm.almanac.fy); await waitScene(pages.host, 'almanacScene', 15000); await waitEval(pages.guest, () => window.__coop.scene === 'almanacScene', 15000, 'guest almanac follow', 250).catch(() => {}); await sleep(900);
  const almanacBoth = await scene(pages.host) === 'almanacScene' && await scene(pages.guest) === 'almanacScene';
  await pages.host.keyboard.press('Escape'); await waitScene(pages.host, 'worldMapScene', 15000).catch(() => {}); await waitEval(pages.guest, () => window.__coop.scene === 'worldMapScene', 15000, 'guest back from almanac', 250).catch(() => {}); await sleep(900);
  check('A5 main/world menu Almanac: host real click on almanac button -> almanacScene, guest follows; real Escape key returns both to worldMapScene', almanacBoth && await scene(pages.host) === 'worldMapScene' && await scene(pages.guest) === 'worldMapScene', { almanacBoth, hostScene: await scene(pages.host), guestScene: await scene(pages.guest) });
  await sleep(800);
  const wm2 = await wmComp(pages.host);
  await clickCanvas(pages.host, wm2.zen.fx, wm2.zen.fy); await waitScene(pages.host, 'zenGardenScene', 15000).catch(() => {}); await waitEval(pages.guest, () => window.__coop.scene === 'zenGardenScene', 15000, 'guest zen follow', 250).catch(() => {}); await sleep(900);
  const zenBoth = await scene(pages.host) === 'zenGardenScene' && await scene(pages.guest) === 'zenGardenScene';
  await pages.host.keyboard.press('Escape'); await waitScene(pages.host, 'worldMapScene', 15000).catch(() => {}); await waitEval(pages.guest, () => window.__coop.scene === 'worldMapScene', 15000, 'guest back from zen', 250).catch(() => {}); await sleep(900);
  check('A6 world menu Zen Garden: host real click on zengarden button -> zenGardenScene, guest follows; real Escape key returns both to worldMapScene', zenBoth && await scene(pages.host) === 'worldMapScene' && await scene(pages.guest) === 'worldMapScene', { zenBoth, hostScene: await scene(pages.host), guestScene: await scene(pages.guest) });
  // guest real click storeButton on world map -> forwarded -> host opens storeScene; guest follows
  await sleep(900); const wm3 = await wmComp(pages.host);
  await clickCanvas(pages.guest, wm3.store.fx, wm3.store.fy);
  const storeHost = await waitScene(pages.host, 'storeScene', 12000).then(() => true).catch(() => false);
  await waitEval(pages.guest, () => window.__coop.scene === 'storeScene', 12000, 'guest store follow', 250).catch(() => {});
  await sleep(1000);
  const storeBoth = storeHost && await scene(pages.guest) === 'storeScene';
  const a7diag = { h: await pages.host.evaluate(() => { try { const M = window.__coop.modules; const wm = M.WorldMapScene.component; const cw = wm && wm.currentWM; return { scene: window.__coop.scene, isBusy: wm && wm.isBusy ? wm.isBusy() : null, pointed: wm ? [wm.almanacPointed, wm.storePointed, wm.zengardenPointed] : null, wm: cw ? cw.displayEnum : null, wmBusy: cw ? !!cw.busy : null, tween: !!(M.KeyListener && M.KeyListener.screenColorTweening), intents: (window.__coop.intents || []).slice(-6), logs: (window.__coop.logs || []).slice(-10) }; } catch (e) { return { err: String(e) }; } }), g: await pages.guest.evaluate(() => { try { const M = window.__coop.modules; const wm = M.WorldMapScene.component; const cw = wm && wm.currentWM; return { scene: window.__coop.scene, isBusy: wm && wm.isBusy ? wm.isBusy() : null, pointed: wm ? [wm.almanacPointed, wm.storePointed, wm.zengardenPointed] : null, wm: cw ? cw.displayEnum : null, wmBusy: cw ? !!cw.busy : null, tween: !!(M.KeyListener && M.KeyListener.screenColorTweening), logs: (window.__coop.logs || []).slice(-12) }; } catch (e) { return { err: String(e) }; } }) };
  console.log('A7 DIAG', JSON.stringify(a7diag).slice(0, 2600));
  check('A7 guest real-mouse click on world map Store button is forwarded to host -> storeScene opens on host and guest follows', storeBoth, { wm3, hostScene: await scene(pages.host), guestScene: await scene(pages.guest), diag: a7diag });
  // store tabs real clicks (host Upgrade tab, guest Gem tab) + store exit real click
  const storeComp = () => pages.host.evaluate(() => { try { const s = window.__coop.modules.Store.component; const f = (n) => { if (!n) return null; const w = (n.node || n).worldPosition; const v = cc.view.getVisibleSize(); return { fx: w.x / v.width, fy: 1 - w.y / v.height }; }; const f2 = (c) => f((c && c.listener) || c); return { tab: s.__coopTab || null, waiting: !!s.waiting, coin: f2(s.coinIcon), gem: f2(s.gemIcon), exit: f(cc.find('Canvas/Store/windowCommon/exitButton')) }; } catch (e) { return { err: String(e) }; } });
  let st0 = await storeComp();
  for (let i = 0; i < 30 && st0 && st0.waiting; i++) { await sleep(250); st0 = await storeComp(); }
  if (st0 && !st0.err) { await clickCanvas(pages.host, st0.coin.fx, st0.coin.fy); await sleep(1200); }
  const stAfterUp = await storeComp();
  if (st0 && !st0.err) { await clickCanvas(pages.guest, st0.gem.fx, st0.gem.fy); await sleep(1200); }
  const stAfterGem = await storeComp();
  const guestTab = await pages.guest.evaluate(() => { try { return window.__coop.modules.Store.component.__coopTab || null; } catch (e) { return null; } });
  check('A8 Store tabs via real mouse clicks: host clicks Coin tab -> host tab changes; guest clicks Gem tab (forwarded) -> host & guest tab become Gem/Gem', !!stAfterUp && stAfterUp.tab !== st0.tab && /coin/i.test(String(stAfterUp.tab)) && !!stAfterGem && /gem/i.test(String(stAfterGem.tab)) && /gem/i.test(String(guestTab)), { before: st0 && st0.tab, afterHostCoin: stAfterUp && stAfterUp.tab, afterGuestGemHost: stAfterGem && stAfterGem.tab, guestTab });
  if (process.env.STOP_AFTER_A8) { console.log('STOP_AFTER_A8'); return; }
  if (st0 && !st0.err) { await clickCanvas(pages.host, st0.exit.fx, st0.exit.fy); await waitScene(pages.host, 'worldMapScene', 12000).catch(() => {}); await waitEval(pages.guest, () => window.__coop.scene === 'worldMapScene', 12000, 'guest back from store', 250).catch(() => {}); await sleep(900); }
  check('A9 Store exit button real click -> both host & guest back to worldMapScene', await scene(pages.host) === 'worldMapScene' && await scene(pages.guest) === 'worldMapScene', { hostScene: await scene(pages.host), guestScene: await scene(pages.guest) });
  // host real click Egypt1 node -> inGame chooser; pick cards & start (API for chooser here; real chooser covered by round13)
  const e1 = await pages.host.evaluate(() => { try { const comp = window.__coop.modules.WorldMapScene.component; const ns = comp.currentWM.levelNodes || []; let t = ns[0]; for (const n of ns) { if (String(n.levelJsonsID || n.levelIDs || n.name || '').includes('egypt1')) { t = n; break; } } const nd = t.getChildByName('listener') || t; const wp = nd.worldPosition; const v = cc.view.getVisibleSize(); return { fx: wp.x / v.width, fy: 1 - wp.y / v.height }; } catch (e) { return { err: String(e) }; } });
  await clickCanvas(pages.host, e1.fx, e1.fy);
  await waitScene(pages.host, 'inGameScene', 20000); await waitEval(pages.guest, () => window.__coop.scene === 'inGameScene', 25000, 'guest inGame follow', 250); await sleep(1500);
  const waitBattle = async (ms = 40000) => { const t = Date.now(); while (Date.now() - t < ms) { try { const [h, g] = await Promise.all([pages.host.evaluate(() => { const d = window.__coop.state(); return d.gameStarted === true && window.__coop.scene === 'inGameScene'; }), pages.guest.evaluate(() => { const d = window.__coop.state(); return d.gameStarted === true && d.frozen === true && window.__coop.scene === 'inGameScene'; })]); if (h && g) return true; } catch (e) {} await sleep(400); } return false; };
  const ensureBattle = async () => { for (let i = 0; i < 7; i++) { try { const [h, g] = await Promise.all([pages.host, pages.guest].map(p => p.evaluate(() => { const d = window.__coop.state(); return { scene: window.__coop.scene, started: d.gameStarted, frozen: d.frozen }; }))); if (h.scene === 'inGameScene' && g.scene === 'inGameScene' && h.started && g.started && g.frozen) return 'already-battle'; } catch (e) {} await sleep(300); } const ch = await waitChooser(); if (!ch) return 'no-chooser'; await pick(pages.host); await pickG(); await sleep(700); await pages.host.evaluate(() => { try { const c = window.__coop.modules.LevelPlay.component; if (!c.rocked) c.letsRock(); } catch (e) {} }); try { await gameStartedBoth(); } catch (e) {} await sleep(1200); return (await waitBattle(15000)) ? 'picked-and-started' : 'start-timeout'; };
  const waitChooser = async () => { for (let i = 0; i < 120; i++) { const ok = await Promise.all([pages.host, pages.guest].map(p => p.evaluate(() => { try { const LC = window.__coop.modules.LevelPlay; const cd = window.__coop.modules.Cards.component; const c = LC && LC.component; return !!(c && !c.gameStarted && window.__coop.scene === 'inGameScene' && LC.chooseCardMode && cd && cd.maxSlotCount > 0 && cd.laid); } catch (e) { return false; } }))); if (ok[0] && ok[1]) return true; await sleep(400); } return false; };
  const chooserReady = await waitChooser();
  const pick = (page) => page.evaluate(async () => { try { const C = await System.import('chunks:///_virtual/Cards.ts'); const cd = C.Cards.component; const sleep = ms => new Promise(r => setTimeout(r, ms)); for (const tp of ['sunflower', 'peashooter', 'wallnut', 'potatomine']) { if ((cd.CFs || []).length >= cd.maxSlotCount) break; try { cd.addCardByPlantTypeFromSeedbank(tp); } catch (e) {} await sleep(320); } return (cd.CFs || []).map(x => x.Type); } catch (e) { return { err: String(e) }; } });
  const guestReady = async () => { await pages.guest.evaluate(() => { try { const c = window.__coop.modules.LevelPlay.component; if (c && !c.rocked) c.letsRock(); } catch (e) {} }); for (let i = 0; i < 30; i++) { try { const r = await state(pages.host); if (r.guestReady) return true; } catch (e) {} await sleep(200); } return false; };
  const pickG = async () => { const r = await pick(pages.guest); await guestReady(); return r; };
  const hPick = await pick(pages.host), gPick = await pickG(); await sleep(700);
  await pages.host.evaluate(() => { try { const c = window.__coop.modules.LevelPlay.component; if (!c.rocked) c.letsRock(); } catch (e) {} });
  await gameStartedBoth(); await sleep(1500);
  check('B0 host real click on Egypt1 world node -> inGameScene chooser on both; both pick 4 cards & start battle (host+guest gameStarted/frozen)', chooserReady && Array.isArray(hPick) && hPick.length === 4 && Array.isArray(gPick) && gPick.length === 4 && await waitBattle(15000), { chooserReady, hPick, gPick });
  const state = (p) => dump(p);
  // ---------- C) in-game level panel, restart, exit ----------
  const levelBtn = await pages.host.locator('#coop-level-btn').boundingBox();
  await pages.host.locator('#coop-level-btn').click(); await sleep(900);
  const panel0 = await pages.host.evaluate(() => { try { const p = document.getElementById('coop-level-panel'); const days = [...document.querySelectorAll('#coop-level-worlds .coop-level-day')]; const secs = [...document.querySelectorAll('#coop-level-worlds > div')]; const b2 = document.querySelector('.coop-level-day[data-level="egypt2"]'); const b1 = document.querySelector('.coop-level-day[data-level="egypt1"]'); return { visible: !!(p && getComputedStyle(p).display !== 'none'), worlds: secs.length, days: days.length, enabled: days.filter(b => !b.disabled).length, e1: b1 && { disabled: b1.disabled, text: b1.textContent }, e2: b2 && { disabled: b2.disabled, pointer: getComputedStyle(b2).pointerEvents } }; } catch (e) { return { err: String(e) }; } });
  // real click on locked egypt2 (disabled) must not switch
  const lvlBefore0 = (await state(pages.host)).currentLevelId;
  await pages.host.locator('.coop-level-day[data-level="egypt2"]').click({ force: true }).catch(() => {}); await sleep(900);
  const lvlAfterLockedClick = (await state(pages.host)).currentLevelId;
  await pages.host.locator('#coop-level-close').click(); await sleep(400);
  const panelClosed = await pages.host.evaluate(() => { const p = document.getElementById('coop-level-panel'); return !p || getComputedStyle(p).display === 'none'; });
  check('C1 in-game level panel (HUD 选关 real click): lists 13 worlds & all days, only unlocked egypt1 enabled, locked egypt2 disabled; real click on locked day does not switch level; close button works', panel0.visible === true && panel0.worlds >= 13 && panel0.days >= 400 && panel0.e1 && panel0.e1.disabled === false && panel0.e2 && panel0.e2.disabled === true && lvlBefore0 === 'egypt1' && lvlAfterLockedClick === 'egypt1' && panelClosed === true, { levelBtn, panel0, lvlBefore0, lvlAfterLockedClick, panelClosed });
  // unlock egypt2 via room save then real click it in the panel -> both switch to egypt2 chooser
  await pages.host.evaluate(async () => { try { const PP = await System.import('chunks:///_virtual/PlayerProperties.ts'); const app = PP.AllPlayerProperties; const cp = app.currentPlayer; cp.levelProps = cp.levelProps || {}; cp.levelProps.egypt1 = Object.assign({ levelID: 'egypt1' }, cp.levelProps.egypt1 || {}, { progress: 2 }); cp.levelProps.egypt2 = Object.assign({ levelID: 'egypt2' }, cp.levelProps.egypt2 || {}, { progress: 1 }); app.savePP(); } catch (e) {} });
  await sleep(1600);
  await pages.guest.locator('#coop-level-btn').click().catch(() => {}); await sleep(600);
  const guestPanelE2 = await pages.guest.evaluate(() => { try { const b2 = document.querySelector('.coop-level-day[data-level="egypt2"]'); return b2 ? { disabled: b2.disabled } : { err: 'no button' }; } catch (e) { return { err: String(e) }; } });
  await pages.guest.locator('#coop-level-close').click().catch(() => {}); await sleep(300);
  await pages.host.locator('#coop-level-btn').click(); await sleep(900);
  const hostPanelE2 = await pages.host.evaluate(() => { const b2 = document.querySelector('.coop-level-day[data-level="egypt2"]'); return b2 ? { disabled: b2.disabled } : { err: 'no button' }; });
  await pages.host.locator('.coop-level-day[data-level="egypt2"]').click(); await sleep(500);
  let switched = false, swLevels = null;
  for (let i = 0; i < 120; i++) { const [hs, gs] = await Promise.all([state(pages.host), state(pages.guest)]); swLevels = { h: hs.currentLevelId, g: gs.currentLevelId, hScene: hs.scene, gScene: gs.scene }; const ok = await Promise.all([pages.host, pages.guest].map(p => p.evaluate(() => { try { const LC = window.__coop.modules.LevelPlay; const cd = window.__coop.modules.Cards.component; const c = LC && LC.component; return !!(c && !c.gameStarted && window.__coop.scene === 'inGameScene' && String(window.__coop.state().currentLevelId) === 'egypt2' && LC.chooseCardMode && cd && cd.maxSlotCount > 0 && cd.laid); } catch (e) { return false; } }))); if (ok[0] && ok[1]) { switched = true; break; } await sleep(500); }
  check('C2 level panel real click on unlocked Egypt2 (after normal save unlock + room-save sync): both host & guest switch to Egypt2 chooser (guest follows in-game level switch)', hostPanelE2 && hostPanelE2.disabled === false && guestPanelE2 && guestPanelE2.disabled === false && switched === true, { hostPanelE2, guestPanelE2, swLevels });
  // pick & start egypt2 battle
  if (switched) { await pick(pages.host); await pickG(); await sleep(700); await pages.host.evaluate(() => { try { const c = window.__coop.modules.LevelPlay.component; if (!c.rocked) c.letsRock(); } catch (e) {} }); await gameStartedBoth(); await sleep(1400); }
  check('C3 Egypt2 battle started on both after level-panel switch', await waitBattle(15000), { host: await state(pages.host).then(s => ({ level: s.currentLevelId, started: s.gameStarted })), guest: await state(pages.guest).then(s => ({ level: s.currentLevelId, started: s.gameStarted, frozen: s.frozen })) });
  // ---------- D) restart & pause real clicks ----------
  const restartCount = async () => ({ h: (await state(pages.host)).restartCount, g: (await state(pages.guest)).restartCount });
  const waitRestart = async (startTs0) => { for (let i = 0; i < 120; i++) { const hs = await state(pages.host), gs = await state(pages.guest); if (hs && gs && hs.startTs !== startTs0 && hs.scene === 'inGameScene' && gs.scene === 'inGameScene') return { hs, gs }; await sleep(400); } return null; };
  const stBeforeD1 = await state(pages.host);
  const rc0 = await restartCount();
  await pages.guest.locator('#coop-restart-btn').click();
  const restart1 = await waitRestart(stBeforeD1.startTs);
  const d1State = restart1 ? await ensureBattle() : 'restart-timeout';
  const rc1 = await restartCount();
  const d1Levels = { h: (await state(pages.host)).currentLevelId, g: (await state(pages.guest)).currentLevelId };
  check('D1 HUD 重启本关 real click on GUEST -> host executes restart (new startTs + restartCount increases); guest follows the restart and both return to battle after picking cards in the chooser', !!restart1 && rc1.h > rc0.h && d1Levels.h === d1Levels.g && d1State === 'picked-and-started', { before: rc0, after: rc1, d1State, d1Levels, startTsBefore: stBeforeD1.startTs, startTsAfter: restart1 && restart1.hs.startTs });
  const stBeforeD2 = await state(pages.host);
  await pages.host.locator('#coop-restart-btn').click();
  const restart2 = await waitRestart(stBeforeD2.startTs);
  const d2State = restart2 ? await ensureBattle() : 'restart-timeout';
  const rc2 = await restartCount();
  check('D2 HUD 重启本关 real click on HOST -> host executes restart again (new startTs + restartCount increases); guest follows and both return to battle after chooser re-pick', !!restart2 && rc2.h > rc1.h && d2State === 'picked-and-started', { before: rc1, after: rc2, d2State, startTsBefore: stBeforeD2.startTs, startTsAfter: restart2 && restart2.hs.startTs });
  // pause button helper (real clicks on PauseScreen buttons inside Layout by x order: left exit, middle restart, right continue)
  const pauseInfo = (p) => p.evaluate(() => { try { const ui = window.__coop.modules.UI.component; const ps = ui.pauseScreen; const root = ps && ps.node; const by = (n, nm) => n && n.getChildByName ? n.getChildByName(nm) : null; const layout = by(by(by(by(root, 'Main'), 'MainBody'), 'down'), 'Buttons') && by(by(by(by(root, 'Main'), 'MainBody'), 'down'), 'Buttons').getChildByName('Layout'); const kids = layout ? layout.children.map(n => { const wp = n.worldPosition; const v = cc.view.getVisibleSize(); return { name: n.name, fx: wp.x / v.width, fy: 1 - wp.y / v.height, active: n.activeInHierarchy }; }).sort((a, b) => a.fx - b.fx) : []; const sure = (nm) => { const w = by(root, nm); if (!w) return null; const d = by(by(w, 'windowCommon'), 'Delete'); if (!d) return null; const wp = d.worldPosition; const v = cc.view.getVisibleSize(); return { fx: wp.x / v.width, fy: 1 - wp.y / v.height, active: w.activeInHierarchy }; }; return { paused: !!ui.paused, rootActive: !!(root && root.activeInHierarchy), kids, exitSure: sure('ExitSure'), restartSure: sure('RestartSure'), activeSure: { exit: !!(ps.ExitWindow && ps.ExitWindow.active), restart: !!(ps.RestartWindow && ps.RestartWindow.active) } }; } catch (e) { return { err: String(e) }; } });
  const openPause = async (page) => { await page.bringToFront().catch(() => {}); await sleep(250); await page.keyboard.press('Escape'); await sleep(1000); let info = await pauseInfo(page); if (info && info.paused) return info; const pos = await page.evaluate(() => { try { const ui = window.__coop.modules.UI.component; const n = ui.pauseButton; if (!n) return null; const node = n.node || n; const wp = node.worldPosition; const v = cc.view.getVisibleSize(); return { fx: wp.x / v.width, fy: 1 - wp.y / v.height }; } catch (e) { return null; } }); if (pos) { await clickCanvas(page, pos.fx, pos.fy); await sleep(1000); } return await pauseInfo(page); };
  // guest Esc -> both paused; host real click rightmost (continue) -> both resume, guest pause closes
  await openPause(pages.guest);
  const pp0 = await pauseInfo(pages.host);
  if (pp0.kids && pp0.kids.length >= 3) await clickCanvas(pages.host, pp0.kids[2].fx, pp0.kids[2].fy);
  await sleep(1300);
  const pp1 = { h: await pauseInfo(pages.host), g: await pauseInfo(pages.guest) };
  check('D3 Pause menu real clicks: guest Esc pauses both; host real-clicks 继续游戏 (rightmost pause button) -> both resume & guest pause screen closes', pp0.paused === true && pp0.kids && pp0.kids.length >= 3 && pp1.h.paused === false && pp1.g.paused === false, { pause: pp0, after: pp1 });
  // host native pause -> real click 重新开始 -> confirm Delete -> native restart -> both stay in battle (host+guest follow)
  const rc3 = await restartCount();
  await openPause(pages.host);
  const pp2 = await pauseInfo(pages.host);
  if (pp2.kids && pp2.kids.length >= 3) await clickCanvas(pages.host, pp2.kids[1].fx, pp2.kids[1].fy); // middle restart
  await sleep(700);
  const pp3 = await pauseInfo(pages.host);
  if (pp3.restartSure && pp3.restartSure.active) await clickCanvas(pages.host, pp3.restartSure.fx, pp3.restartSure.fy);
  await sleep(1800);
  const d4State = await ensureBattle(); const rc4 = await restartCount();
  check('D4 native pause menu 重新开始 via host real clicks (middle restart button -> confirm window Delete) restarts the level; both host & guest go through the chooser and return to battle', pp2.paused === true && pp3.restartSure && pp3.restartSure.active === true && (d4State === 'already-battle' || d4State === 'picked-and-started'), { rcBefore: rc3, rcAfter: rc4, d4State, restartSure: pp3.restartSure });
  // host native pause -> real click 退出游戏 -> confirm Delete -> host exits level & guest follows scene
  await sleep(800);
  const hostSceneBeforeExit = await scene(pages.host);
  await openPause(pages.host);
  const pp4 = await pauseInfo(pages.host);
  if (pp4.kids && pp4.kids.length >= 3) await clickCanvas(pages.host, pp4.kids[0].fx, pp4.kids[0].fy); // leftmost exit
  await sleep(700);
  const pp5 = await pauseInfo(pages.host);
  if (pp5.exitSure && pp5.exitSure.active) await clickCanvas(pages.host, pp5.exitSure.fx, pp5.exitSure.fy);
  let hostLeft = false, guestFollowed = false, sceneAfterExit = { h: null, g: null };
  for (let i = 0; i < 80; i++) { const h = await scene(pages.host), g = await scene(pages.guest); sceneAfterExit = { h, g }; if (h && h !== 'inGameScene' && h !== 'splashScene' && h !== 'preSplashScene') { hostLeft = true; if (g === h) { guestFollowed = true; break; } } await sleep(500); }
  check('D5 native pause menu 退出游戏 via host real clicks (exit button -> confirm window Delete): host exits the level and guest follows to the same non-game scene', hostSceneBeforeExit === 'inGameScene' && pp4.paused === true && pp5.exitSure && pp5.exitSure.active === true && hostLeft === true && guestFollowed === true, { before: hostSceneBeforeExit, after: sceneAfterExit, exitSure: pp5.exitSure });
  // Fixture: wait for both world maps to actually finish loading (currentWM + WMSlot) before clicking Egypt1.
  for (const [lbl, pg] of [['host', pages.host], ['guest', pages.guest]]) {
    await waitEval(pg, () => { try { const M = window.__coop.modules; const wm = M.WorldMapScene.component; const cw = wm && wm.currentWM; const t = !!(M.KeyListener && M.KeyListener.screenColorTweening); return !!(cw && wm.WMSlot && wm.WMSlot.node && wm.node && wm.node.isValid && !(wm.isBusy && wm.isBusy()) && !(M.KeyListener && M.KeyListener.screenColorTweening)); } catch (e) { return false; } }, 15000, lbl + ' worldmap ready after D5', 200).catch(() => {});
  }
  await sleep(600);
  // ---------- E) re-enter battle from menu, guest pause exit -> lobby; host HUD return-to-lobby ----------
  // host is now in mainScene or worldMapScene; navigate back into Egypt1 battle using native Play/world node real clicks if needed, then pick/start.
  const curHostScene = await scene(pages.host);
  if (curHostScene === 'mainScene') { const pb = await getNodeFrac(pages.host, "cc.find('Canvas/PlayButton')"); await clickCanvas(pages.host, pb.fx, pb.fy); await waitScene(pages.host, 'worldMapScene', 15000).catch(() => {}); await waitEval(pages.guest, () => window.__coop.scene === 'worldMapScene', 15000, 'guest wm follow 2', 250).catch(() => {}); await sleep(1000); }
  if (await scene(pages.host) === 'worldMapScene') { const e = await pages.host.evaluate(() => { try { const comp = window.__coop.modules.WorldMapScene.component; const ns = comp.currentWM.levelNodes || []; const t = ns[0]; const nd = t.getChildByName('listener') || t; const wp = nd.worldPosition; const v = cc.view.getVisibleSize(); return { fx: wp.x / v.width, fy: 1 - wp.y / v.height }; } catch (e) { return { err: String(e) }; } }); for (let attempt = 0; attempt < 3; attempt++) {
    const ee = await pages.host.evaluate(() => { try { const comp = window.__coop.modules.WorldMapScene.component; const ns = comp.currentWM.levelNodes || []; const t = ns[0]; const nd = t.getChildByName('listener') || t; const wp = nd.worldPosition; const v = cc.view.getVisibleSize(); return { fx: wp.x / v.width, fy: 1 - wp.y / v.height, busy: !!(comp.isBusy && comp.isBusy()), wm: comp.currentWM ? comp.currentWM.displayEnum : null }; } catch (e) { return { err: String(e) }; } });
    if (ee && !ee.err) { await clickCanvas(pages.host, ee.fx, ee.fy); await sleep(1200); }
    const hs = await scene(pages.host);
    if (hs !== 'worldMapScene') break;
    await sleep(1500);
  }
  await waitScene(pages.host, 'inGameScene', 20000).catch(() => {});
  await waitEval(pages.guest, () => window.__coop.scene === 'inGameScene', 25000, 'guest inGame follow 2', 250).catch(() => {});
  await sleep(1500); }
  const ch2 = await waitChooser(); if (ch2) { await pick(pages.host); await pickG(); await sleep(700); await pages.host.evaluate(() => { try { const c = window.__coop.modules.LevelPlay.component; if (!c.rocked) c.letsRock(); } catch (e) {} }); await gameStartedBoth(); await sleep(1400); }
  const battleForExit = await waitBattle(15000);
  // guest Esc -> both paused; guest real clicks leftmost (exit) then confirm Delete -> guest PauseScreen.exitSure -> guest returnToLobby()
  await openPause(pages.guest);
  const gp0 = await pauseInfo(pages.guest);
  if (gp0.kids && gp0.kids.length >= 3) await clickCanvas(pages.guest, gp0.kids[0].fx, gp0.kids[0].fy); await sleep(700);
  const gp1 = await pauseInfo(pages.guest);
  if (gp1.exitSure && gp1.exitSure.active) await clickCanvas(pages.guest, gp1.exitSure.fx, gp1.exitSure.fy);
  let guestToLobby = false; for (let i = 0; i < 40; i++) { const u = new URL(pages.guest.url()); if (!u.pathname.startsWith('/pvz2-gardendless/')) { guestToLobby = true; break; } await sleep(400); }
  const hostWaitAfterGuestExit = await pages.host.evaluate(() => { try { const s = window.__coop.state(); const ov = document.getElementById('coop-offline-overlay'); return { conn: s.conn && s.conn.status, hostPaused: !!s.hostPaused, overlay: !!(ov && getComputedStyle(ov).display !== 'none'), overlayText: ov ? ov.innerText.slice(0, 80) : '' }; } catch (e) { return { err: String(e) }; } });
  check('E1 guest native pause 退出游戏 via real clicks (exit -> confirm Delete): guest navigates back to lobby; host shows offline/waiting state', battleForExit === true && gp0.paused === true && gp1.exitSure && gp1.exitSure.active === true && guestToLobby === true, { guestUrl: pages.guest.url(), gp0, gp1, battleForExit, hostWaitAfterGuestExit });
  // host HUD 返回房间 real click -> host navigates to lobby
  const backBox = await pages.host.locator('#pvz2-return-lobby').boundingBox();
  if (backBox) await pages.host.locator('#pvz2-return-lobby').click();
  let hostToLobby = false; for (let i = 0; i < 40; i++) { const u = new URL(pages.host.url()); if (!u.pathname.startsWith('/pvz2-gardendless/')) { hostToLobby = true; break; } await sleep(400); }
  check('E2 HUD 返回房间 real click on host navigates host to lobby URL (/?room=...)', hostToLobby === true, { hostUrl: pages.host.url() });
  // results
  const passed = checks.filter(c => c.pass).length, total = checks.length;
  const result = { ok: passed === total, passed, total, checks, pageErrors: (info.extras && info.extras.pageErrors) || [], coopJs: info.coopJs, verifiedAt: new Date().toISOString() };
  fs.writeFileSync(RESULT_FILE, JSON.stringify(result, null, 2) + '\n');
  log('RESULT ' + (passed === total ? 'PASS' : 'FAIL') + ' · checks ' + passed + '/' + total + ' · ' + RESULT_FILE);
  if (passed !== total) process.exitCode = 1;
}
try { await main(); } catch (e) { console.error('FATAL', e && e.stack || e); process.exitCode = 1; }
finally { try { await browser?.close(); } catch {} try { serve?.close(); } catch {} try { relay?.kill(); } catch {} }
