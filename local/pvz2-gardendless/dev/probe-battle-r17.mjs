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
const RESULT_FILE = path.join(HERE, 'probe-battle-r17-result.json');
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


async function pickCards(page, n) {
  return page.evaluate(async (count) => {
    const C = await System.import('chunks:///_virtual/Cards.ts'); const cd = C.Cards.component; const sleepMs = ms => new Promise(r => setTimeout(r, ms));
    const seedList = (cd.seedChooser && cd.seedChooser.CFs || []).map(x => x.Type);
    for (let k = 0; k < 10; k++) {
      const have = new Set(cd.CFs.map(x => x.Type));
      for (const tp of seedList) {
        if (cd.CFs.length >= count) break;
        if (have.has(tp)) continue;
        try { cd.addCardByPlantTypeFromSeedbank(tp); have.add(tp); } catch (e) { /* ignore */ }
        await sleepMs(300);
      }
      if (cd.CFs.length >= count) break;
    }
    return { picked: cd.CFs.map(x => x.Type), max: cd.maxSlotCount };
  }, n);
}
async function cardUIFrac(page, idx) {
  return page.evaluate((i) => { try { const c = window.__coop.modules.Cards.component; const cu = (c.cardsUIUpper || [])[i]; const n = cu && (cu.node || cu.cardNode); if (!n) return { err: 'no card UI node', len: (c.cardsUIUpper || []).length }; const wp = n.worldPosition; const vis = cc.view.getVisibleSize(); return { fx: wp.x / vis.width, fy: 1 - wp.y / vis.height }; } catch (e) { return { err: String(e) }; } }, idx);
}
async function cellInfo(page, l, c) {
  return page.evaluate(({ l, c }) => { try { const pics = window.__coop.modules; const lnc = pics.Square.getLnC(l, c); return { n: lnc.getAllPlants().length, types: lnc.getAllPlants().map(p => p.Plant_Type) }; } catch (e) { return { err: String(e) }; } }, { l, c });
}
async function zombieDump(page) {
  return page.evaluate(() => { try { const M = window.__coop.modules; const cm = cc.find('CharacterManager').getComponent(M.CharacterManager); const pool = [...(cm.zombiePool || []), ...(cm.hypnoZombiePool || [])]; return pool.filter(z => z && !z.dead).map(z => ({ type: z.Zombie_Type || null, data: z.Zombie_Type_Data || null, coopType: z.__coopType || null, armors: (z.armors || []).map(a => ({ keys: Object.keys(a || {}).slice(0, 14), type: a && (a.Type || a.ArmorType || a.Zombie_Armor_Type || a.TypeName || a.armorType || a.name) || null, health: a && (a.health != null ? a.health : a.Health) })), lane: z.lIndex != null ? z.lIndex : (z.inLane && z.inLane.LaneIndex) })); } catch (e) { return { err: String(e) }; } });
}
async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const prov = spawnSync(process.execPath, ['scripts/provision-pvz2-gardendless.mjs', '--sync'], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 120000 });
  if (prov.status !== 0) throw new Error('provision failed: ' + (prov.stderr || prov.stdout || '').slice(0, 400));
  relayPort = await freePort(); servePort = await freePort();
  relay = spawn(process.execPath, [path.join(HERE, 'relay.mjs'), String(relayPort), '--host', '127.0.0.1', '--verbose'], { cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  await waitLine(relay, /coop relay listening/, 10000, 'relay');
  serve = await startStatic(); servePort = serve.address().port; await new Promise(r => setTimeout(r, 100));
  browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--no-proxy-server', '--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
  pages.host = await mkPage(0, 'r17battle', '主机甲|客机乙', { width: 1280, height: 860 });
  pages.guest = await mkPage(1, 'r17battle', '主机甲|客机乙', { width: 1000, height: 760 });
  await Promise.all([
    waitEval(pages.host, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 180000, 'host menu', 300),
    waitEval(pages.guest, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 180000, 'guest menu', 300),
  ]);
  await sleep(800);
  const playPos = await nodeFrac(pages.host, "cc.find('Canvas/PlayButton')");
  await realClickFrac(pages.host, playPos.fx, playPos.fy);
  await waitScene(pages.host, 'worldMapScene', 20000);
  await waitEval(pages.guest, () => window.__coop.scene === 'worldMapScene', 20000, 'guest worldmap', 250);
  await sleep(1200);
  const wmPos = await pages.host.evaluate(() => { try { const WM = window.__coop.modules.WorldMapScene; const wm = WM.component.currentWM; const ns = wm.levelNodes || []; let t = ns[0]; for (const n of ns) { const ids = String(n.levelJsonsID || n.levelIDs || n.name || ''); if (ids.includes('egypt1')) { t = n; break; } } const nd = t.getChildByName('listener') || t; const wp = nd.worldPosition; const vis = cc.view.getVisibleSize(); return { fx: wp.x / vis.width, fy: 1 - wp.y / vis.height }; } catch (e) { return { err: String(e) }; } });
  if (wmPos.err) throw new Error('egypt1 position: ' + wmPos.err);
  await realClickFrac(pages.host, wmPos.fx, wmPos.fy);
  await waitScene(pages.host, 'inGameScene', 20000);
  await waitEval(pages.guest, () => window.__coop.scene === 'inGameScene', 30000, 'guest inGameScene', 250);
  const chooserReady = async () => { const t0 = Date.now(); while (Date.now() - t0 < 40000) { const ok = await Promise.all([pages.host, pages.guest].map(p => p.evaluate(async () => { try { const LC = await System.import('chunks:///_virtual/levelController.ts'); const C = await System.import('chunks:///_virtual/Cards.ts'); const c = LC.LevelPlay.component; const cd = C.Cards.component; return !!(c && !c.gameStarted && LC.LevelPlay.chooseCardMode && cd && cd.maxSlotCount > 0 && cd.laid === true); } catch (e) { return false; } }))); if (ok[0] && ok[1]) return true; await sleep(300); } return false; };
  const ready = await chooserReady();
  log('chooser ready', ready);
  const hPick = await pickCards(pages.host, 4);
  const gPick3 = await pickCards(pages.guest, 3);
  await sleep(1500);
  const before = { h: await dump(pages.host), g: await dump(pages.guest) };
  log('BEFORE HOST ROCK', JSON.stringify({ hDeck: before.h.guestDeck, hReady: before.h.guestReady, gPick3, hLevel: before.h.currentLevelId, gLevel: before.g.currentLevelId }));
  check('guest picked only 3 cards; host deck full 4', gPick3.picked.length === 3 && hPick.picked.length === 4, { hPick, gPick3 });
  await pages.host.evaluate(async () => { const LC = await System.import('chunks:///_virtual/levelController.ts'); LC.LevelPlay.component.letsRock(); });
  await sleep(1800);
  const blocked = { h: await dump(pages.host), g: await dump(pages.guest) };
  check('host Let\'s Rock waits for guest full deck (host not started, hostStartRequested)', blocked.h.gameStarted === false && blocked.h.hostStartRequested === true && blocked.g.gameStarted === false, { hStarted: blocked.h.gameStarted, requested: blocked.h.hostStartRequested, gStarted: blocked.g.gameStarted, gPhase: blocked.g.phase });
  await pickCards(pages.guest, 4);
  await sleep(1300);
  const fullNoReady = { h: await dump(pages.host), g: await dump(pages.guest) };
  log('FULL 4 NOT READY', JSON.stringify({ hStarted: fullNoReady.h.gameStarted, requested: fullNoReady.h.hostStartRequested, hDeck: fullNoReady.h.guestDeck, gStarted: fullNoReady.g.gameStarted }));
  check('guest full 4 cards but not pressed Lets Rock: host still waits (not started)', fullNoReady.h.gameStarted === false && fullNoReady.g.gameStarted === false && fullNoReady.h.guestDeck.length === 4, { hStarted: fullNoReady.h.gameStarted, requested: fullNoReady.h.hostStartRequested, deck: fullNoReady.h.guestDeck, gStarted: fullNoReady.g.gameStarted });
  await pages.guest.evaluate(async () => { const LC = await System.import('chunks:///_virtual/levelController.ts'); LC.LevelPlay.component.letsRock(); });
  await sleep(700);
  let started = false; try { await gameStartedBoth(); started = true; } catch (e) { log('wait start failed', e.message); }
  await sleep(1200);
  const afterStart = { h: await dump(pages.host), g: await dump(pages.guest) };
  const gCf = await pages.guest.evaluate(() => { try { const C = window.__coop.modules.Cards.component; return { cf: (C.CFs || []).map(x => x.Type), chosen: (window.__coop.state().startCards || []) }; } catch (e) { return { err: String(e) }; } });
  const hCardBar = await pages.host.evaluate(() => { try { const C = window.__coop.modules.Cards.component; return { hostCf: (C.CFs || []).map(x => x.Type), hostCus: (C.CUs || []).map(x => x.Type || null) }; } catch (e) { return { err: String(e) }; } });
  check('after guest 4th card host auto-starts; both started; guest frozen with 4 cards', started && afterStart.h.gameStarted && afterStart.g.gameStarted && afterStart.g.frozen && afterStart.h.guestDeck.length === 4 && (afterStart.g.startCards || []).length === 4 && gCf.cf.length === 4, { hGuestDeck: afterStart.h.guestDeck, gStartCards: afterStart.g.startCards, gCf, hCardBar, hPhase: afterStart.h.phase, gPhase: afterStart.g.phase });
  const card0 = await cardUIFrac(pages.guest, 0);
  log('guest card0 UI', JSON.stringify(card0));
  if (!card0.err) {
    await realClickFrac(pages.guest, card0.fx, card0.fy); await sleep(700);
    const sel1 = { g: await uiIndex(pages.guest), h: await dump(pages.host) };
    await realClickFrac(pages.guest, card0.fx, card0.fy); await sleep(900);
    const sel2 = { g: await uiIndex(pages.guest), h: await dump(pages.host) };
    log('SELECT/CANCEL', JSON.stringify({ sel1: { g: sel1.g, hSel: sel1.h.hostGuestSel }, sel2: { g: sel2.g, hSel: sel2.h.hostGuestSel } }));
    check('guest card click selects (guest ui + host guestSel both slot 0)', sel1.g.index === 0 && sel1.h.hostGuestSel && sel1.h.hostGuestSel.index === 0, { sel1g: sel1.g, sel1h: sel1.h.hostGuestSel });
    check('guest clicking same card again cancels and stays cancelled on both (ui=-1, hostGuestSel=-1)', sel2.g.index === -1 && sel2.h.hostGuestSel && sel2.h.hostGuestSel.index === -1, { sel2g: sel2.g, sel2h: sel2.h.hostGuestSel });
  }
  const sunA0 = { h: await dump(pages.host), g: await dump(pages.guest) };
  await grantSun(2000); await sleep(1400);
  const sunA = { h: await dump(pages.host), g: await dump(pages.guest) };
  check('shared sun sync: guest visible counter equals host after sun grant', typeof sunA.g.sunLive === 'number' && Math.abs(sunA.g.sunLive - sunA.h.sun) <= 1, { hostSun: sunA.h.sun, guestSunLive: sunA.g.sunLive, guestSnapSun: sunA.g.sun, before: { h: sunA0.h.sunLive, g: sunA0.g.sunLive } });
  const cCell = await cellFrac(pages.guest, 2, 1);
  const pBefore = await cellInfo(pages.host, 2, 1);
  await realClickFrac(pages.guest, card0.fx, card0.fy); await sleep(500);
  await realClickFrac(pages.guest, cCell.fx, cCell.fy); await sleep(1700);
  const pAfter = await cellInfo(pages.host, 2, 1);
  const sunB = { h: await dump(pages.host), g: await dump(pages.guest) };
  log('GUEST PLANT', JSON.stringify({ pBefore, pAfter, hSun: sunB.h.sun, gSunLive: sunB.g.sunLive, gSel: sunB.h.hostGuestSel, errs: (sunB.h.mirrorErrors || []) }));
  check('guest real-mouse planting on empty cell creates exactly 1 plant on host and deducts sun once', pBefore.n === 0 && pAfter.n === 1 && sunB.h.sun === sunA.h.sun - 50, { pBefore, pAfter, sunBefore: sunA.h.sun, sunAfter: sunB.h.sun });
  const card1 = await cardUIFrac(pages.guest, 1);
  await realClickFrac(pages.guest, card1.fx, card1.fy); await sleep(500);
  await realClickFrac(pages.guest, cCell.fx, cCell.fy); await sleep(1700);
  const pAfter2 = await cellInfo(pages.host, 2, 1);
  const sunC = { h: await dump(pages.host), g: await dump(pages.guest) };
  const lastIntent = await pages.host.evaluate(() => { try { const a = window.__coop.intents || []; return a.slice(-3); } catch (e) { return []; } });
  log('OVERLAP ATTEMPT', JSON.stringify({ pAfter2, hSun: sunC.h.sun, gSunLive: sunC.g.sunLive, hWarn: (sunC.h.warnings || []).slice(-2), lastIntent }));
  check('guest planting onto occupied cell is rejected (still 1 plant, sun unchanged, guest snapshot still synced)', pAfter2.n === 1 && sunC.h.sun === sunB.h.sun && Math.abs((sunC.g.sunLive || 0) - sunC.h.sun) <= 1, { pAfter2, sunBefore: sunB.h.sun, sunAfter: sunC.h.sun, guestSunLive: sunC.g.sunLive, lastIntent: lastIntent.slice(-1) });
  const hCell = await cellFrac(pages.host, 2, 2);
  const hCard0 = await cardUIFrac(pages.host, 0);
  if (!hCard0.err) { await realClickFrac(pages.host, hCard0.fx, hCard0.fy); await sleep(500); await realClickFrac(pages.host, hCell.fx, hCell.fy); await sleep(1500); }
  const hCellPlants = await cellInfo(pages.host, 2, 2);
  const gSelNow = await uiIndex(pages.guest);
  if (gSelNow.index !== 1 && !card1.err) { await realClickFrac(pages.guest, card1.fx, card1.fy); await sleep(450); }
  const gCell22 = await cellFrac(pages.guest, 2, 2);
  await realClickFrac(pages.guest, gCell22.fx, gCell22.fy); await sleep(1600);
  const hCellPlants2 = await cellInfo(pages.host, 2, 2);
  const sunD = { h: await dump(pages.host), g: await dump(pages.guest) };
  log('HOST/GUEST SAME CELL', JSON.stringify({ hostPlanted: hCellPlants, afterGuestTry: hCellPlants2, hSun: sunD.h.sun, gSunLive: sunD.g.sunLive }));
  check('host plant + guest trying same cell does not overlap (exactly 1 plant, guest sun matches)', hCellPlants.n === 1 && hCellPlants2.n === 1 && Math.abs((sunD.g.sunLive || 0) - sunD.h.sun) <= 1, { hCellPlants, hCellPlants2, sunHost: sunD.h.sun, sunGuest: sunD.g.sunLive });
  await pages.host.evaluate(async () => {
    try { const M = window.__coop.modules; const sleepMs = ms => new Promise(r => setTimeout(r, ms)); for (const [type, lane, col] of [['basic', 0, 6], ['conehead', 1, 6], ['buckethead', 2, 6]]) { try { const lnc = M.Square.getLnC(lane, col); const r = lnc.SpawnZombieByZombieType(type, undefined, false, 0.5); if (r && typeof r.then === 'function') await r; } catch (e) { window.__zSpawnErr = (window.__zSpawnErr || []).concat(type + ': ' + (e && e.message || e)); } await sleepMs(350); } } catch (e) { window.__zSpawnErr = String(e); }
  });
  await sleep(2800);
  const zSpawnErr = await pages.host.evaluate(() => window.__zSpawnErr || null); log('zSpawnErr', JSON.stringify(zSpawnErr));
  const zh = await zombieDump(pages.host), zg = await zombieDump(pages.guest);
  log('ZOMBIES HOST', JSON.stringify(zh).slice(0, 1600)); log('ZOMBIES GUEST', JSON.stringify(zg).slice(0, 1600));
  await pages.host.screenshot({ path: path.join(HERE, 'shots', 'probe-r17-zombies-host.png') });
  await pages.guest.screenshot({ path: path.join(HERE, 'shots', 'probe-r17-zombies-guest.png') });
  const norm = (t) => String(t || '').toLowerCase().replace(/[^a-z]/g, '');
  const hostTypes = (Array.isArray(zh) ? zh : []).map(z => norm(z.type)).filter(Boolean).sort();
  const guestTypes = (Array.isArray(zg) ? zg : []).map(z => norm(z.type)).filter(Boolean).sort();
  check('zombie mirror keeps host zombie types incl armor variants (host types == guest types, 3 zombies)', Array.isArray(zh) && Array.isArray(zg) && zh.length >= 3 && JSON.stringify(hostTypes) === JSON.stringify(guestTypes), { host: zh.map(z => ({ type: z.type, data: z.data, armors: z.armors })), guest: zg.map(z => ({ type: z.type, data: z.data, coop: z.coopType, armors: z.armors })) });
  await sleep(500);
  check('no page errors', info.extras.pageErrors.length === 0, info.extras.pageErrors);
  const ok = checks.every(c => c.pass);
  const result = { ok, checks, verifiedAt: new Date().toISOString(), pageErrors: info.extras.pageErrors };
  try { fs.writeFileSync(path.join(OUT_DIR, 'probe-battle-r17-result.json'), JSON.stringify(result, null, 2)); } catch (e) {}
  log('RESULT ' + (ok ? 'PASS' : 'FAIL') + ' · checks ' + checks.filter(c => c.pass).length + '/' + checks.length);
  if (!ok) process.exitCode = 1;
}
try { await main(); } catch (e) { console.error('FATAL', e && e.stack || e); process.exitCode = 1; } finally { try { await browser?.close(); } catch (e) {} try { serve?.close(); } catch (e) {} try { relay?.kill(); } catch (e) {} }
