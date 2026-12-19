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
const RESULT_FILE = path.join(HERE, 'probe-r17-menu-result.json');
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


async function pick4(page) {
  return page.evaluate(async () => {
    const C = await System.import('chunks:///_virtual/Cards.ts'); const cd = C.Cards.component; const sleepMs = ms => new Promise(r => setTimeout(r, ms));
    let guard = 0;
    while (cd.CFs.length < 4 && guard++ < 30) {
      const have = new Set(cd.CFs.map(x => x.Type));
      const tp = (cd.seedChooser.CFs || []).map(x => x.Type).find(t => !have.has(t));
      if (!tp) break;
      try { cd.addCardByPlantTypeFromSeedbank(tp); } catch (e) {}
      await sleepMs(300);
    }
    return cd.CFs.map(x => x.Type);
  });
}
async function mapState(page) {
  return page.evaluate(() => { try { const M = window.__coop.modules; const wm = M.WorldMapScene.component; const cw = wm.currentWM; return { scene: window.__coop.scene, wm: cw && (cw.displayEnum ?? 0), mapX: cw ? cw.mapX : null, busy: !!(wm.isBusy && wm.isBusy()) }; } catch (e) { return { err: String(e) }; } });
}
async function speedState(page) {
  return page.evaluate(() => { try { const M = window.__coop.modules; const ui = M.UI.component; return { gs: Number(M.UIExports && M.UIExports.gamingSpeed) || 1, director: Number(cc.director.gameSpeed) || 1, paused: !!ui.paused }; } catch (e) { return { err: String(e) }; } });
}
async function dragCanvas(page, fx0, fy0, fx1, fy1, steps = 12) {
  const r = await canvasRect(page); if (!r || r.err) throw new Error('canvasRect ' + JSON.stringify(r));
  const x0 = r.x + fx0 * r.w, y0 = r.y + fy0 * r.h, x1 = r.x + fx1 * r.w, y1 = r.y + fy1 * r.h;
  await page.mouse.move(x0, y0); await page.mouse.down();
  for (let i = 1; i <= steps; i++) { await page.mouse.move(x0 + (x1 - x0) * i / steps, y0 + (y1 - y0) * i / steps); await sleep(35); }
  await page.mouse.up(); await sleep(250);
  return { x0, y0, x1, y1 };
}
async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const prov = spawnSync(process.execPath, ['scripts/provision-pvz2-gardendless.mjs', '--sync'], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 120000 });
  if (prov.status !== 0) throw new Error('provision failed');
  relayPort = await freePort(); servePort = await freePort();
  relay = spawn(process.execPath, [path.join(HERE, 'relay.mjs'), String(relayPort), '--host', '127.0.0.1', '--verbose'], { cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  await waitLine(relay, /coop relay listening/, 10000, 'relay');
  serve = await startStatic(); servePort = serve.address().port; await sleep(100);
  browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--no-proxy-server', '--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
  pages.host = await mkPage(0, 'r17menu', '主机甲|客机乙', { width: 1300, height: 860 });
  pages.guest = await mkPage(1, 'r17menu', '主机甲|客机乙', { width: 1000, height: 760 });
  await Promise.all([
    waitEval(pages.host, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 180000, 'host menu', 300),
    waitEval(pages.guest, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 180000, 'guest menu', 300),
  ]);
  await sleep(700);
  const mainPanels = (p) => p.evaluate(() => { try { const M = window.__coop.modules; const m = cc.find('Canvas').getComponent(M.MainScene); return { setting: !!(m.settingWindow && m.settingWindow.active), players: !!(m.playersWindow && m.playersWindow.active) }; } catch (e) { return { err: String(e) }; } });
  const gSet = await nodeFrac(pages.guest, "cc.find('Canvas/SettingButton')");
  if (!gSet.err) await realClickFrac(pages.guest, gSet.fx, gSet.fy); await sleep(900);
  const mp1 = { h: await mainPanels(pages.host), g: await mainPanels(pages.guest) };
  log('MAIN SETTING PANELS', JSON.stringify(mp1));
  check('guest real-mouse click on main Settings opens settings window on BOTH host and guest', mp1.h.setting === true && mp1.g.setting === true, mp1);
  await pages.host.evaluate(() => { try { const m = cc.find('Canvas').getComponent(window.__coop.modules.MainScene); if (m.settingWindow && m.settingWindow.active) { if (m.setting) m.setting(); else m.settingWindow.active = false; } } catch (e) {} }); await sleep(600);
  const gPlayer = await nodeFrac(pages.guest, "cc.find('Canvas/PlayerSelectorButton')");
  if (!gPlayer.err) await realClickFrac(pages.guest, gPlayer.fx, gPlayer.fy); await sleep(900);
  const mp2 = { h: await mainPanels(pages.host), g: await mainPanels(pages.guest) };
  log('MAIN PLAYER PANELS', JSON.stringify(mp2));
  check('guest real-mouse click on main PlayerSelector opens players window on BOTH host and guest', mp2.h.players === true && mp2.g.players === true, mp2);
  await pages.host.evaluate(() => { try { const m = cc.find('Canvas').getComponent(window.__coop.modules.MainScene); if (m.playersWindow && m.playersWindow.active) { if (m.players) m.players(); else m.playersWindow.active = false; } } catch (e) {} }); await sleep(600);
  const playPos = await nodeFrac(pages.host, "cc.find('Canvas/PlayButton')");
  await realClickFrac(pages.host, playPos.fx, playPos.fy);
  await waitScene(pages.host, 'worldMapScene', 20000);
  await waitEval(pages.guest, () => window.__coop.scene === 'worldMapScene', 20000, 'guest worldmap', 250);
  await sleep(1800);
  const wmPanelState = (p) => p.evaluate(() => { try { const wm = window.__coop.modules.WorldMapScene.component; return { scene: window.__coop.scene, setting: !!(wm.settingWindow && wm.settingWindow.active), arcade: !!(wm.arcadeWindow && wm.arcadeWindow.active), arcadeShown: !!wm.arcadeShown }; } catch (e) { return { err: String(e) }; } });
  const gWmBtn = (name) => pages.guest.evaluate((name) => { try { const wm = window.__coop.modules.WorldMapScene.component; let n = cc.find('Canvas/Buttons/' + name); if (!n) n = wm[name] && (wm[name].node || wm[name]); if (!n) return { err: 'no ' + name }; const wp = n.worldPosition; const vis = cc.view.getVisibleSize(); return { fx: wp.x / vis.width, fy: 1 - wp.y / vis.height }; } catch (e) { return { err: String(e) }; } }, name);
  const gs = await gWmBtn('settingButton'); if (!gs.err) await realClickFrac(pages.guest, gs.fx, gs.fy); await sleep(900);
  const wp1 = { h: await wmPanelState(pages.host), g: await wmPanelState(pages.guest) };
  log('WM SETTING PANELS', JSON.stringify({ gs, wp1 }));
  check('guest real-mouse click on world map Settings opens settings window on BOTH host and guest', wp1.h.setting === true && wp1.g.setting === true, { gs, wp1 });
  await pages.host.evaluate(() => { try { window.__coop.modules.WorldMapScene.component.settingWindow.active = false; } catch (e) {} }); await sleep(600);
  const ga = await gWmBtn('arcadeButton'); if (!ga.err) await realClickFrac(pages.guest, ga.fx, ga.fy); await sleep(900);
  const wp2 = { h: await wmPanelState(pages.host), g: await wmPanelState(pages.guest) };
  log('WM ARCADE PANELS', JSON.stringify({ ga, wp2 }));
  check('guest real-mouse click on world map Arcade opens arcade window on BOTH host and guest', wp2.h.arcade === true && wp2.g.arcade === true, { ga, wp2 });
  await pages.host.evaluate(() => { try { const wm = window.__coop.modules.WorldMapScene.component; wm.arcadeWindow.active = false; wm.arcadeShown = false; } catch (e) {} }); await sleep(600);
  const gst = await gWmBtn('storeButton'); if (!gst.err) await realClickFrac(pages.guest, gst.fx, gst.fy); await sleep(1800);
  const sc1 = [await pages.host.evaluate(() => window.__coop.scene), await pages.guest.evaluate(() => window.__coop.scene)];
  check('guest real-mouse click on world map Store (different viewport) opens storeScene on both sides', sc1[0] === 'storeScene' && sc1[1] === 'storeScene', { gst, sc1 });
  const stExit = await nodeFrac(pages.host, "cc.find('Canvas/Store/windowCommon/exitButton')");
  if (!stExit.err) { await realClickFrac(pages.host, stExit.fx, stExit.fy); } else { log('store exit node err', JSON.stringify(stExit)); }
  let sc2 = ['', ''];
  for (let i = 0; i < 40; i++) { await sleep(350); sc2 = [await pages.host.evaluate(() => window.__coop.scene), await pages.guest.evaluate(() => window.__coop.scene)]; if (sc2[0] === 'worldMapScene' && sc2[1] === 'worldMapScene') break; }
  log('BACK FROM STORE', JSON.stringify({ stExit, sc2 }));
  check('host real-mouse Store exit returns both to worldMapScene', sc2[0] === 'worldMapScene' && sc2[1] === 'worldMapScene', { stExit, sc2 });
  let backOk = false;
  for (let i = 0; i < 50; i++) {
    await sleep(400);
    const st = await Promise.all([pages.host, pages.guest].map(p => mapState(p)));
    if (st[0].scene === 'worldMapScene' && st[1].scene === 'worldMapScene' && st[0].wm === 1 && st[1].wm === 1 && st[0].busy === false && st[1].busy === false && Math.abs((st[0].mapX || 0) - (st[1].mapX || 0)) <= 2) { backOk = true; break; }
  }
  await sleep(800);
  log('worldmap settled after store', backOk);
  const m0 = { h: await mapState(pages.host), g: await mapState(pages.guest) };
  log('MAP start', JSON.stringify(m0));
  // guest drags map right-to-left (finger left = map moves left)
  await dragCanvas(pages.guest, 0.62, 0.5, 0.30, 0.5, 14); await sleep(1600);
  const m1 = { h: await mapState(pages.host), g: await mapState(pages.guest) };
  log('MAP after guest drag left', JSON.stringify(m1));
  check('guest real-mouse drag moves host world map and guest mapX follows within 2px', m1.h.mapX < m0.h.mapX - 15 && Math.abs(m1.h.mapX - m1.g.mapX) <= 2, { m0, m1 });
  // host drags map right (map moves right)
  await dragCanvas(pages.host, 0.30, 0.5, 0.55, 0.5, 14); await sleep(1600);
  const m2 = { h: await mapState(pages.host), g: await mapState(pages.guest) };
  log('MAP after host drag right', JSON.stringify(m2));
  check('host real-mouse drag moves map right and guest mapX follows within 2px', m2.h.mapX > m1.h.mapX + 10 && Math.abs(m2.h.mapX - m2.g.mapX) <= 2, { m1, m2 });
  // guest wheel on map (negative deltaY scroll up) -> host mapX changes & guest follows
  const r = await canvasRect(pages.guest);
  await pages.guest.mouse.move(r.x + r.w * 0.5, r.y + r.h * 0.5);
  await pages.guest.mouse.wheel(0, -300); await sleep(1600);
  const m3 = { h: await mapState(pages.host), g: await mapState(pages.guest) };
  log('MAP after guest wheel up', JSON.stringify(m3));
  check('guest wheel on world map drives host moveBy and guest mapX follows', Math.abs(m3.h.mapX - m3.g.mapX) <= 2 && Math.abs(m3.h.mapX - m2.h.mapX) > 1, { m2, m3 });
  // enter Egypt1: host real click node
  const wmPos = await pages.host.evaluate(() => { try { const wm = window.__coop.modules.WorldMapScene.component.currentWM; const ns = wm.levelNodes || []; let t = ns[0]; for (const n of ns) { const ids = String(n.levelJsonsID || n.levelIDs || n.name || ''); if (ids.includes('egypt1')) { t = n; break; } } const nd = t.getChildByName('listener') || t; const wp = nd.worldPosition; const vis = cc.view.getVisibleSize(); return { fx: wp.x / vis.width, fy: 1 - wp.y / vis.height }; } catch (e) { return { err: String(e) }; } });
  await realClickFrac(pages.host, wmPos.fx, wmPos.fy);
  await waitScene(pages.host, 'inGameScene', 20000);
  await waitEval(pages.guest, () => window.__coop.scene === 'inGameScene', 30000, 'guest inGameScene', 250);
  // wait chooser ready both
  let chooserOk = false; for (let i = 0; i < 100; i++) { chooserOk = (await Promise.all([pages.host, pages.guest].map(p => p.evaluate(() => { try { const M = window.__coop.modules; const c = M.LevelPlay.component; const cd = M.Cards.component; return !!(c && !c.gameStarted && M.LevelPlay.chooseCardMode && cd && cd.maxSlotCount > 0 && cd.laid); } catch (e) { return false; } })))).every(Boolean); if (chooserOk) break; await sleep(300); }
  log('chooser ready', chooserOk);
  await pick4(pages.host); await pick4(pages.guest); await sleep(500); await pages.guest.evaluate(async () => { const LC = await System.import('chunks:///_virtual/levelController.ts'); LC.LevelPlay.component.letsRock(); }); await sleep(700);
  await pages.host.evaluate(async () => { const LC = await System.import('chunks:///_virtual/levelController.ts'); LC.LevelPlay.component.letsRock(); });
  await gameStartedBoth(); await sleep(1200);
  const s0 = { h: await speedState(pages.host), g: await speedState(pages.guest) };
  const btnPos = await pages.host.evaluate(() => { try { const ui = window.__coop.modules.UI.component; const n = ui.s2xButton && ui.s2xButton.node; const wp = n.worldPosition; const vis = cc.view.getVisibleSize(); return { fx: wp.x / vis.width, fy: 1 - wp.y / vis.height, active: n.activeInHierarchy }; } catch (e) { return { err: String(e) }; } });
  log('SPEED before', JSON.stringify({ s0, btnPos }));
  await realClickFrac(pages.host, btnPos.fx, btnPos.fy); await sleep(900);
  const s1 = { h: await speedState(pages.host), g: await speedState(pages.guest) };
  log('SPEED after host click', JSON.stringify(s1));
  check('host clicks native 2x button -> both gamingSpeed 1.5 and director.gameSpeed 1.5', s1.h.gs === 1.5 && s1.g.gs === 1.5 && s1.h.director === 1.5 && s1.g.director === 1.5, { s0, s1 });
  const gBtnPos = await pages.guest.evaluate(() => { try { const ui = window.__coop.modules.UI.component; const n = ui.s2xButton && ui.s2xButton.node; const wp = n.worldPosition; const vis = cc.view.getVisibleSize(); return { fx: wp.x / vis.width, fy: 1 - wp.y / vis.height }; } catch (e) { return { err: String(e) }; } });
  await realClickFrac(pages.guest, gBtnPos.fx, gBtnPos.fy); await sleep(1000);
  const s2 = { h: await speedState(pages.host), g: await speedState(pages.guest) };
  log('SPEED after guest click', JSON.stringify(s2));
  check('guest clicks 2x button -> intent toggles host & guest back to 1x', s2.h.gs === 1 && s2.g.gs === 1 && s2.h.director === 1 && s2.g.director === 1, { s1, s2 });
  await sleep(400);
  check('no page errors', info.extras.pageErrors.length === 0, info.extras.pageErrors);
  const ok = checks.every(c => c.pass);
  try { fs.writeFileSync(path.join(OUT_DIR, 'probe-r17-menu-result.json'), JSON.stringify({ ok, checks, verifiedAt: new Date().toISOString(), pageErrors: info.extras.pageErrors }, null, 2)); } catch (e) {}
  log('RESULT ' + (ok ? 'PASS' : 'FAIL') + ' · checks ' + checks.filter(c => c.pass).length + '/' + checks.length);
  if (!ok) process.exitCode = 1;
}
try { await main(); } catch (e) { console.error('FATAL', e && e.stack || e); process.exitCode = 1; } finally { try { await browser?.close(); } catch (e) {} try { serve?.close(); } catch (e) {} try { relay?.kill(); } catch (e) {} }
