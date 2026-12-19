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
const RESULT_FILE = path.join(HERE, 'probe-menu-nodes.json');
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
  const prov = spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'provision-pvz2-gardendless.mjs'), '--sync'], { encoding: 'utf8', timeout: 120000 });
  relayPort = await freePort(); servePort = await freePort();
  relay = spawn(process.execPath, [path.join(HERE, 'relay.mjs'), String(relayPort), '--host', '127.0.0.1', '--verbose'], { cwd: HERE });
  await waitLine(relay, /coop relay listening/, 8000, 'relay');
  serve = await startStatic(); servePort = serve.address().port;
  browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--no-proxy-server', '--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
  pages.host = await mkPage(0, 'r14probe', '向日葵队长|豌豆射手', { width: 1440, height: 900 });
  pages.guest = await mkPage(1, 'r14probe', '向日葵队长|豌豆射手', { width: 1000, height: 760 });
  await Promise.all([waitEval(pages.host, () => window.__coop && window.__coop.ready && window.__coop.state().phase === 'menu', 180000, 'host boot'), waitEval(pages.guest, () => window.__coop && window.__coop.ready && window.__coop.state().phase === 'menu', 180000, 'guest boot')]);
  await sleep(800);
  const treeDump = (page) => page.evaluate(() => {
    const out = {};
    const walk = (node, depth, prefix, arr) => { if (!node || depth > 3) return; const name = node.name || '?'; arr.push(prefix + name + (node.activeInHierarchy ? '' : ' [off]')); if (depth < 3) { for (const c of (node.children || [])) walk(c, depth + 1, prefix + name + '/', arr); } };
    for (const p of ['Canvas']) { const n = cc.find(p); if (n) { const arr = []; for (const c of (n.children || [])) walk(c, 1, '', arr); out[p] = arr.slice(0, 120); } }
    const btnInfo = (node, label) => { if (!node) return null; const b = node.getComponent(cc.Button); let handlers = []; try { handlers = (b && b.clickEvents || []).map(e => e.handler); } catch (e) {} const wp = node.worldPosition; const vis = cc.view.getVisibleSize(); return { label, name: node.name, active: node.activeInHierarchy, fx: wp.x / vis.width, fy: 1 - wp.y / vis.height, handlers, children: (node.children || []).map(c => c.name) }; };
    return out;
  });
  const mainInfo = (page) => page.evaluate(() => {
    try { const M = window.__coop.modules; const m = cc.find('Canvas').getComponent(M.MainScene); return { hasM: !!m, keys: m ? Object.keys(m).filter(k => /window|Window|showing|Shown|player/i.test(k)) : [], settingActive: m && m.settingWindow && m.settingWindow.active, playersActive: m && m.playersWindow && m.playersWindow.active, nodeNames: m ? Object.keys(m).filter(k => /Button|button|Window|window|Label/.test(k)) : [] }; } catch (e) { return { err: String(e) }; }
  });
  log('MAIN tree', JSON.stringify(await treeDump(pages.host)).slice(0, 3000));
  log('MAIN info', JSON.stringify(await mainInfo(pages.host)));
  const clickBy = async (expr) => { const p = await nodeFrac(pages.host, expr); if (p.err) { log('node err', expr, JSON.stringify(p)); return; } await realClickFrac(pages.host, p.fx, p.fy); };
  // setting & player buttons toggles
  await clickBy("cc.find('Canvas/SettingButton')"); await sleep(700); log('after setting btn', JSON.stringify(await mainInfo(pages.host)));
  await pages.host.evaluate(() => { try { const m = cc.find('Canvas').getComponent(window.__coop.modules.MainScene); if (m.settingWindow && m.settingWindow.active) m.setting ? m.setting() : (m.settingWindow.active = false); } catch (e) {} }); await sleep(500);
  await clickBy("cc.find('Canvas/PlayerSelectorButton')"); await sleep(700); log('after player btn', JSON.stringify(await mainInfo(pages.host)));
  await pages.host.evaluate(() => { try { const m = cc.find('Canvas').getComponent(window.__coop.modules.MainScene); if (m.playersWindow && m.playersWindow.active) m.players ? m.players() : (m.playersWindow.active = false); } catch (e) {} }); await sleep(500);
  // play -> worldmap
  await clickBy("cc.find('Canvas/PlayButton')"); await waitScene(pages.host, 'worldMapScene', 20000); await waitEval(pages.guest, () => window.__coop.scene === 'worldMapScene', 20000, 'guest wm'); await sleep(1500);
  const wmInfo = await pages.host.evaluate(async () => {
    try { const comp = window.__coop.modules.WorldMapScene && window.__coop.modules.WorldMapScene.component; const wm = comp && comp.currentWM; const btn = cc.find('Canvas/Buttons'); const btns = btn ? btn.children.map(c => { const b = c.getComponent(cc.Button); let h=[]; try { h=(b&&b.clickEvents||[]).map(e=>e.handler); } catch(e){} const wp=c.worldPosition; const vis=cc.view.getVisibleSize(); return { name: c.name, active: c.activeInHierarchy, fx: wp.x/vis.width, fy: 1-wp.y/vis.height, handlers: h }; }) : []; const nodes = (wm && wm.levelNodes || []).map(n => { try { const nd = n.getChildByName ? (n.getChildByName('listener') || n) : n.node; const wp = nd.worldPosition; return { ids: n.levelJsonsID || n.levelIDs, unlocked: n._unlocked, finished: n._finished, fx: wp.x/cc.view.getVisibleSize().width, fy: 1-wp.y/cc.view.getVisibleSize().height }; } catch (e) { return { err: String(e) }; } }); return { currentWM: comp.currentWM && comp.currentWM.displayEnum, wmKeys: Object.keys(comp).slice(0, 40), buttons: btns, nodeCount: nodes.length, nodesSample: nodes.slice(0, 12), nodeEgy1: nodes.find(n => JSON.stringify(n.ids||'').includes('egypt1')), nodeEgy2: nodes.find(n => JSON.stringify(n.ids||'').includes('egypt2')), wmChildren: (wm && wm.node ? wm.node.children.map(c => c.name) : []), storeComps: Object.keys(await System.import('chunks:///_virtual/Store.ts')) }; } catch (e) { return { err: String(e) }; }
  });
  log('WORLDMAP info', JSON.stringify(wmInfo).slice(0, 3500));
  // store enter via host real click worldmap storeButton
  const storeBtn = await nodeFrac(pages.host, "cc.find('Canvas/Buttons/storeButton')"); log('storeBtn', JSON.stringify(storeBtn));
  if (!storeBtn.err) { await realClickFrac(pages.host, storeBtn.fx, storeBtn.fy); }
  const storeScene = await waitScene(pages.host, 'storeScene', 15000).then(() => true).catch(() => false);
  log('store opened', storeScene);
  if (storeScene) {
    await waitEval(pages.guest, () => window.__coop.scene === 'storeScene', 15000, 'guest store').catch((e) => log('guest store timeout', String(e)));
    await sleep(1000);
    const stInfo = await pages.host.evaluate(async () => { try { const ST = await System.import('chunks:///_virtual/Store.ts'); const s = ST.Store.component; const tab = (n) => { if (!n) return null; const b = n.getComponent(cc.Button); let h = []; try { h = (b && b.clickEvents || []).map(e => e.handler); } catch (e) {} const wp = n.worldPosition; const vis = cc.view.getVisibleSize(); return { name: n.name, active: n.activeInHierarchy, fx: wp.x / vis.width, fy: 1 - wp.y / vis.height, handlers: h }; }; const btn = cc.find('Canvas/Store/Buttons') || cc.find('Canvas/Buttons') || cc.find('Canvas/Store'); const out = { nodeChildren: (cc.find('Canvas/Store') ? cc.find('Canvas/Store').children.map(c => c.name) : []), sKeys: Object.keys(s).slice(0, 60), tabs: {} }; for (const k of ['plantIcon','upgradeIcon','coinIcon','gemIcon','zenIcon','costumeIcon','exitButton','exitBtn','backButton']) { if (s[k]) out.tabs[k] = tab(s[k].node || s[k]); } const all = []; const walk = (n, d) => { if (!n || d > 2) return; const b = n.getComponent && n.getComponent(cc.Button); if (b) { let h = []; try { h = (b.clickEvents || []).map(e => e.handler); } catch (e) {} const wp = n.worldPosition; all.push({ name: n.name, path: n.parent && n.parent.name, fx: wp.x / cc.view.getVisibleSize().width, fy: 1 - wp.y / cc.view.getVisibleSize().height, handlers: h }); } for (const c of (n.children || [])) walk(c, d + 1); }; walk(cc.find('Canvas/Store'), 0); out.buttons = all.slice(0, 25); return out; } catch (e) { return { err: String(e) }; } });
    log('STORE info', JSON.stringify(stInfo).slice(0, 3000));
    // exit store via button handler 'exit' if found
    const exitBtn = (stInfo.buttons || []).find(b => /exit/i.test(b.name) || (b.handlers||[]).includes('exit'));
    if (exitBtn) { await realClickFrac(pages.host, exitBtn.fx, exitBtn.fy); await waitScene(pages.host, 'worldMapScene', 10000).then(() => log('store exit -> worldmap ok')).catch(() => log('store exit failed')); await sleep(1500); }
  }
  // click egypt1 node -> inGame chooser
  await waitScene(pages.host, 'worldMapScene', 15000).catch(() => {});
  const e1 = await pages.host.evaluate(() => { try { const WM = window.__coop.modules.WorldMapScene; const wm = WM.component.currentWM; const ns = wm.levelNodes || []; let t = ns[0] || null; for (const n of ns) { const ids = String(n.levelJsonsID || n.levelIDs || n.name || ''); if (ids.includes('egypt1')) { t = n; break; } } if (!t) return { err: 'no nodes', n: ns.length }; const nd = t.getChildByName('listener') || t; const wp = nd.worldPosition; const vis = cc.view.getVisibleSize(); return { fx: wp.x / vis.width, fy: 1 - wp.y / vis.height, ids: t.levelJsonsID, unlocked: t._unlocked, finished: t._finished }; } catch (e) { return { err: String(e) }; } });
  log('egypt1 node', JSON.stringify(e1));
  if (!e1.err) await realClickFrac(pages.host, e1.fx, e1.fy);
  await waitScene(pages.host, 'inGameScene', 20000).catch((e) => log('ingame wait', String(e)));
  await sleep(1500);
  // dump pause screen & UI nodes
  const pauseInfo = await pages.host.evaluate(async () => { try { const m = window.__coop.modules; const ui = m.UI.component; const ps = ui.pauseScreen; const out = { uiKeys: Object.keys(ui).filter(k => /pause|Pause|menu|Menu|button|Button|level|Level/i.test(k)), psKeys: ps ? Object.keys(ps).slice(0, 80) : null, psChildren: ps && ps.node ? ps.node.children.map(c => c.name) : [] }; const walk = (n, d, arr) => { if (!n || d > 2) return; const b = n.getComponent && n.getComponent(cc.Button); if (b) { let h = []; try { h = (b.clickEvents || []).map(e => e.handler); } catch (e) {} const wp = n.worldPosition; arr.push({ name: n.name, parent: n.parent && n.parent.name, fx: wp.x / cc.view.getVisibleSize().width, fy: 1 - wp.y / cc.view.getVisibleSize().height, handlers: h, active: n.activeInHierarchy }); } for (const c of (n.children || [])) walk(c, d + 1, arr); }; out.psButtons = []; if (ps && ps.node) walk(ps.node, 0, out.psButtons);
    out.tree = []; const walk2 = (n, d, pref) => { if (!n || d > 5) return; const wp = n.worldPosition || {x:0,y:0}; const vis = cc.view.getVisibleSize(); out.tree.push({ path: pref + n.name, active: n.activeInHierarchy, fx: +(wp.x / vis.width).toFixed(3), fy: +(1 - wp.y / vis.height).toFixed(3), comps: (n.components || []).map(c => c.constructor && c.constructor.name).slice(0, 4) }); for (const c of (n.children || [])) walk2(c, d + 1, pref + n.name + '/'); }; if (ps && ps.node) walk2(ps.node, 0, '');
    out.exitWindowActive = ps.ExitWindow && ps.ExitWindow.active; out.restartWindowActive = ps.RestartWindow && ps.RestartWindow.active; out.restartButton = ps.restartButton && { name: ps.restartButton.name, active: ps.restartButton.active, fx: ps.restartButton.worldPosition.x / cc.view.getVisibleSize().width, fy: 1 - ps.restartButton.worldPosition.y / cc.view.getVisibleSize().height };
    return out; } catch (e) { return { err: String(e) }; } });
  log('PAUSE info', JSON.stringify(pauseInfo).slice(0, 9000));
  // unlock egypt2 in host+guest saves then dump level panel buttons
  await pages.host.evaluate(async () => { try { const PP = await System.import('chunks:///_virtual/PlayerProperties.ts'); const app = PP.AllPlayerProperties; const cp = app.currentPlayer; cp.levelProps = cp.levelProps || {}; cp.levelProps.egypt2 = Object.assign({ levelID: 'egypt2' }, cp.levelProps.egypt2 || {}, { progress: 1 }); cp.levelProps.egypt1 = Object.assign({ levelID: 'egypt1' }, cp.levelProps.egypt1 || {}, { progress: 2 }); app.savePP(); } catch (e) {} });
  await sleep(1500);
  const panelInfo = await pages.host.evaluate(() => { try { const btn = document.getElementById('coop-level-btn'); const b = btn && btn.getBoundingClientRect(); return { btn: b ? { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height), text: btn.textContent } : null, restartBtn: (() => { const e = document.getElementById('coop-restart-btn'); const r = e && e.getBoundingClientRect(); return r ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), text: e.textContent } : null; })(), backBtn: (() => { const e = document.getElementById('pvz2-return-lobby'); const r = e && e.getBoundingClientRect(); return r ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), text: e.textContent } : null; })(), pzActions: document.getElementById('pz-actions') ? document.getElementById('pz-actions').innerText : null }; } catch (e) { return { err: String(e) }; } });
  log('DOM buttons', JSON.stringify(panelInfo));
}
try { await main(); } catch (e) { console.error('FATAL', e && e.stack || e); }
finally { try { await browser?.close(); } catch {} try { serve?.close(); } catch {} try { relay?.kill(); } catch {} }
