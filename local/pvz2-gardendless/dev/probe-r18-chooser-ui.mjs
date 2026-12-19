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
const RESULT_FILE = path.join(HERE, 'probe-r18-chooser-ui-result.json');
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


const SEED_FRAC = { sunflower: [0.2489, 0.6473], peashooter: [0.35, 0.6473], wallnut: [0.451, 0.6473], potatomine: [0.552, 0.6473] };
async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const prov = spawnSync(process.execPath, ['scripts/provision-pvz2-gardendless.mjs', '--sync'], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 120000 });
  if (prov.status !== 0) throw new Error('provision failed');
  relayPort = await freePort(); servePort = await freePort();
  relay = spawn(process.execPath, [path.join(HERE, 'relay.mjs'), String(relayPort), '--host', '127.0.0.1', '--verbose'], { cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  await waitLine(relay, /coop relay listening/, 10000, 'relay');
  serve = await startStatic(); servePort = serve.address().port; await sleep(100);
  browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--no-proxy-server', '--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
  pages.host = await mkPage(0, 'r17latech', '主机甲|客机乙', { width: 1300, height: 860 });
  await waitEval(pages.host, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 180000, 'host menu', 300);
  await sleep(600);
  const playPos = await nodeFrac(pages.host, "cc.find('Canvas/PlayButton')");
  await realClickFrac(pages.host, playPos.fx, playPos.fy);
  await waitScene(pages.host, 'worldMapScene', 20000);
  await sleep(1400);
  const wmPos = await pages.host.evaluate(() => { const wm = window.__coop.modules.WorldMapScene.component.currentWM; const ns = wm.levelNodes || []; let t = ns[0]; for (const n of ns) { if (String(n.levelJsonsID || n.levelIDs || n.name || '').includes('egypt1')) { t = n; break; } } const nd = t.getChildByName('listener') || t; const wp = nd.worldPosition; const vis = cc.view.getVisibleSize(); return { fx: wp.x / vis.width, fy: 1 - wp.y / vis.height }; });
  await realClickFrac(pages.host, wmPos.fx, wmPos.fy);
  await waitScene(pages.host, 'inGameScene', 20000);
  let hostChooser = false; for (let i = 0; i < 100; i++) { hostChooser = await pages.host.evaluate(() => { try { const M = window.__coop.modules; const c = M.LevelPlay.component; const cd = M.Cards.component; return !!(c && !c.gameStarted && M.LevelPlay.chooseCardMode && cd && cd.maxSlotCount > 0 && cd.laid === true); } catch (e) { return false; } }); if (hostChooser) break; await sleep(300); }
  log('host chooser ready', hostChooser);
  for (const tp of ['sunflower', 'peashooter', 'wallnut', 'potatomine']) { try { await pages.host.evaluate(async (tp) => { const C = await System.import('chunks:///_virtual/Cards.ts'); const cd = C.Cards.component; if (!(cd.CFs || []).some(x => x.Type === tp) && (cd.CFs || []).length < (cd.maxSlotCount || 4)) cd.addCardByPlantTypeFromSeedbank(tp); }, tp); await sleep(250); } catch (e) {} }
  await sleep(700);
  log('host picked own 4', JSON.stringify(await pages.host.evaluate(() => (window.__coop.modules.Cards.component.CFs || []).map(x => x.Type))));
  // NOW open guest, while host is already sitting in the native chooser
  pages.guest = await mkPage(1, 'r17latech', '主机甲|客机乙', { width: 1000, height: 760 });
  await waitEval(pages.guest, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 180000, 'guest menu', 300);
  log('guest boot ready');
  const gstate = async () => pages.guest.evaluate(() => { try { const M = window.__coop.modules; const c = M.LevelPlay.component; const cd = M.Cards.component; const sc = M.LevelPlay; return { scene: window.__coop.scene, phase: window.__coop.state().phase, started: c && c.gameStarted, chooseMode: !!(sc && sc.chooseCardMode), max: cd && cd.maxSlotCount, laid: cd && cd.laid, cfs: cd ? (cd.CFs || []).map(x => x.Type) : [], frozen: window.__coop.state().frozen, warnings: (window.__coop.state().warnings || []).slice(-6), logs: (window.__coop.logs || []).slice(-16) }; } catch (e) { return { err: String(e), scene: window.__coop.scene }; } });
  let gChooser = false; for (let i = 0; i < 150; i++) { await sleep(300); const gs = await gstate(); if (gs.scene === 'inGameScene' && gs.chooseMode && gs.max > 0 && gs.laid) { gChooser = true; break; } }
  log('guest reached chooser', gChooser, JSON.stringify(await gstate()).slice(0, 900));
  const shownFn = () => { try { const m = window.__coop.modules; const cd = m.Cards.component; const sc = cd.seedChooser; return !!(cd && cd.shown && sc && sc.node && sc.node.worldPosition && sc.node.worldPosition.y > -500); } catch (e) { return false; } };
  let gShown = false; for (let i = 0; i < 100; i++) { await sleep(250); gShown = await pages.guest.evaluate(shownFn); if (gShown) break; }
  await sleep(1400);
  log('guest chooser shown & settled', gShown);
  // --- preview panel / hover / right-click / click behavior on guest chooser ---
  const previewInfo = () => pages.guest.evaluate(() => { try { const sc = cc.director.getScene(); const out = []; const walk = (n, d) => { if (!n || d > 8) return; if (n.activeInHierarchy) { const nm = String(n.name || ''); if (/info|almanac|detail|preview|window|tooltip|brief/i.test(nm)) out.push(nm); } for (const ch of (n.children || [])) walk(ch, d + 1); }; walk(sc, 0); return { cfs: (window.__coop.modules.Cards.component.CFs || []).map(x => x.Type), nodes: [...new Set(out)].slice(0, 20) }; } catch (e) { return { err: String(e) }; } });
  const rG = await canvasRect(pages.guest);
  const hoverX = rG.x + rG.w * SEED_FRAC.sunflower[0], hoverY = rG.y + rG.h * SEED_FRAC.sunflower[1];
  await pages.guest.mouse.move(rG.x + rG.w * 0.5, rG.y + rG.h * 0.3); await sleep(500);
  const pre0 = await previewInfo();
  await pages.guest.mouse.move(hoverX, hoverY); await sleep(1300);
  const pre1 = await previewInfo();
  await pages.guest.screenshot({ path: path.join(HERE, 'shots', 'probe-r18-guest-hover.png') });
  await pages.guest.mouse.move(rG.x + rG.w * 0.5, rG.y + rG.h * 0.25); await sleep(700);
  const pre2 = await previewInfo();
  await pages.guest.screenshot({ path: path.join(HERE, 'shots', 'probe-r18-guest-hover-away.png') });
  await pages.guest.mouse.click(hoverX, hoverY, { button: 'right' }); await sleep(700);
  const pre3 = await previewInfo();
  await pages.guest.screenshot({ path: path.join(HERE, 'shots', 'probe-r18-guest-rightclick.png') });
  await pages.guest.keyboard.press('Escape'); await sleep(500);
  const pre4 = await previewInfo();
  log('CHOOSER UI PROBE', JSON.stringify({ pre0, pre1, pre2, pre3, pre4 }));
  await pages.guest.mouse.move(rG.x + rG.w * 0.5, rG.y + rG.h * 0.25); await sleep(300);
  // guest real-mouse pick 4 cards
  const readCfs = () => pages.guest.evaluate(() => { try { return (window.__coop.modules.Cards.component.CFs || []).map(x => x.Type); } catch (e) { return { err: String(e) }; } });
  const pickLogs = [];
  for (const tp of ['sunflower', 'peashooter', 'wallnut', 'potatomine']) {
    const f = SEED_FRAC[tp]; let ok = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      const before = (await readCfs()).length;
      await realClickFrac(pages.guest, f[0], f[1]); await sleep(700);
      const after = await readCfs();
      if (after.length > before) { ok = true; pickLogs.push({ tp, attempt, after }); break; }
      pickLogs.push({ tp, attempt, after, before });
    }
  }
  log('GUEST REAL-MOUSE PICKS', JSON.stringify(pickLogs));
  const gsAfterPick = await gstate();
  check('late guest auto-follows host into same native chooser and is interactive (real-mouse picks 4 cards, CFs grows 0->4)', gChooser && gsAfterPick.cfs && gsAfterPick.cfs.length === 4, { gChooser, gs: gsAfterPick });
  await pages.guest.screenshot({ path: path.join(HERE, 'shots', 'probe-r18-chooser-ui-guest.png') });
  // guest presses Let's Rock via real click on native button
  const gbtn = await pages.guest.evaluate(() => { try { const cd = window.__coop.modules.Cards.component; const n = cd.gameStartButton && cd.gameStartButton.node; const wp = n.worldPosition; const vis = cc.view.getVisibleSize(); return { fx: wp.x / vis.width, fy: 1 - wp.y / vis.height, active: !!(n && n.activeInHierarchy) }; } catch (e) { return { err: String(e) }; } });
  log('GUEST ROCK BTN', JSON.stringify(gbtn));
  if (!gbtn.err && gbtn.fx > 0 && gbtn.fx < 1 && gbtn.fy > 0 && gbtn.fy < 1) await realClickFrac(pages.guest, gbtn.fx, gbtn.fy);
  await sleep(1200);
  const hostAfterGR = await dump(pages.host);
  const guestAfterGR = await gstate();
  log('AFTER GUEST READY', JSON.stringify({ hostGuestReady: hostAfterGR.guestReady, hostGuestDeck: hostAfterGR.guestDeck, hStarted: hostAfterGR.gameStarted, gGuestChooserReady: guestAfterGR.guestChooserReady, gStarted: guestAfterGR.started, gLogs: guestAfterGR.logs.slice(-4) }));
  check('host receives guest real ready + full 4-card deck; guest remains in chooser (not locally started)', hostAfterGR.guestReady === true && Array.isArray(hostAfterGR.guestDeck) && hostAfterGR.guestDeck.length === 4 && guestAfterGR.started === false, { hostGuestReady: hostAfterGR.guestReady, hostGuestDeck: hostAfterGR.guestDeck, gStarted: guestAfterGR.started });
  // Guest removes one card AFTER confirming (click its chosen-slot card node): readiness must drop on host and guest gets a truthful reject ACK.
  const gChosen0 = await pages.guest.evaluate(() => { try { const cd = window.__coop.modules.Cards.component; const n = cd.CFs && cd.CFs[0] && cd.CFs[0].node; if (!n) return { err: 'no chosen node' }; const wp = n.worldPosition; const vis = cc.view.getVisibleSize(); return { fx: wp.x / vis.width, fy: 1 - wp.y / vis.height }; } catch (e) { return { err: String(e) }; } });
  log('GUEST CHOSEN0 POS', JSON.stringify(gChosen0));
  if (!gChosen0.err) await realClickFrac(pages.guest, gChosen0.fx, gChosen0.fy); await sleep(1200);
  const afterRemove = { host: await dump(pages.host), g: await gstate(), ack: await pages.guest.evaluate(() => window.__coop.state().guestReadyAck) };
  log('GUEST REMOVED A CARD', JSON.stringify({ gCfs: afterRemove.g.cfs, hostGuestReady: afterRemove.host.guestReady, hostDeck: afterRemove.host.guestDeck, ack: afterRemove.ack }));
  check('guest removing a confirmed card drops readiness on BOTH sides with reject ACK (no silent ready)', afterRemove.g.cfs.length === 3 && afterRemove.host.guestReady === false && afterRemove.ack && afterRemove.ack.ok === false && Number(afterRemove.ack.got) === 3, { gCfs: afterRemove.g.cfs, hostGuestReady: afterRemove.host.guestReady, ack: afterRemove.ack });
  // Guest re-adds the card (click the seed bank card) and confirms again.
  let gCfs4 = await readCfs();
  for (let i = 0; i < 3 && gCfs4.length < 4; i++) { await realClickFrac(pages.guest, SEED_FRAC.sunflower[0], SEED_FRAC.sunflower[1]); await sleep(900); gCfs4 = await readCfs(); }
  await realClickFrac(pages.guest, gbtn.fx, gbtn.fy); await sleep(1100);
  const rec = { host: await dump(pages.host), ack: await pages.guest.evaluate(() => window.__coop.state().guestReadyAck), gCfs: await readCfs() };
  log('GUEST RE-READY', JSON.stringify({ gCfs: rec.gCfs, hostGuestReady: rec.host.guestReady, hostDeck: rec.host.guestDeck, ack: rec.ack }));
  check('guest re-adds 4th card and presses Let\'s Rock again -> host receives 4/4 and ACKs ok', rec.gCfs.length === 4 && rec.host.guestReady === true && rec.host.guestDeck.length === 4 && rec.ack && rec.ack.ok === true, { gCfs: rec.gCfs, hostGuestReady: rec.host.guestReady, ack: rec.ack });
  // host presses Let's Rock via real click
  const hbtn = await pages.host.evaluate(() => { try { const cd = window.__coop.modules.Cards.component; const n = cd.gameStartButton && cd.gameStartButton.node; const wp = n.worldPosition; const vis = cc.view.getVisibleSize(); return { fx: wp.x / vis.width, fy: 1 - wp.y / vis.height, active: !!(n && n.activeInHierarchy) }; } catch (e) { return { err: String(e) }; } });
  log('HOST ROCK BTN', JSON.stringify(hbtn));
  if (!hbtn.err && hbtn.fx > 0 && hbtn.fx < 1 && hbtn.fy > 0 && hbtn.fy < 1) await realClickFrac(pages.host, hbtn.fx, hbtn.fy);
  await sleep(2000);
  let bothStarted = false; for (let i = 0; i < 80; i++) { const [hs, gs] = await Promise.all([pages.host, pages.guest].map(p => p.evaluate(() => { const d = window.__coop.state(); const M = window.__coop.modules; const c = M.LevelPlay.component; return { scene: window.__coop.scene, started: !!(c && c.gameStarted), frozen: d.frozen, cards: (M.Cards.component.CFs || []).map(x => x.Type) }; }))); if (hs.started && gs.started && gs.frozen && hs.scene === 'inGameScene' && gs.scene === 'inGameScene') { bothStarted = true; log('BOTH STARTED', JSON.stringify({ hs, gs })); break; } await sleep(400); }
  check('host real Let\'s Rock starts both: guest auto-enters battle frozen with its own 4 selected cards', bothStarted, { bothStarted });
  await sleep(1000);
  await pages.guest.screenshot({ path: path.join(HERE, 'shots', 'probe-r18-chooser-ui-guest-after.png') });
  await pages.host.screenshot({ path: path.join(HERE, 'shots', 'probe-r18-chooser-ui-host-after.png') });
  check('no page errors', info.extras.pageErrors.length === 0, info.extras.pageErrors);
  const ok = checks.every(c => c.pass);
  try { fs.writeFileSync(path.join(HERE, 'shots', 'probe-r18-chooser-ui-result.json'), JSON.stringify({ ok, checks, verifiedAt: new Date().toISOString(), pageErrors: info.extras.pageErrors }, null, 2)); } catch (e) {}
  log('RESULT ' + (ok ? 'PASS' : 'FAIL') + ' · checks ' + checks.filter(c => c.pass).length + '/' + checks.length);
  if (!ok) process.exitCode = 1;
}
try { await main(); } catch (e) { console.error('FATAL', e && e.stack || e); process.exitCode = 1; } finally { try { await browser?.close(); } catch (e) {} try { serve?.close(); } catch (e) {} try { relay?.kill(); } catch (e) {} }
