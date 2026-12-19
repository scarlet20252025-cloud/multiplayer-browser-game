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
const RESULT_FILE = path.join(HERE, 'probe-r17-end-result.json');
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
async function zDump(page) {
  return page.evaluate(() => { try { const M = window.__coop.modules; const cm = cc.find('CharacterManager').getComponent(M.CharacterManager); const pool = [...(cm.zombiePool || []), ...(cm.hypnoZombiePool || [])]; return pool.filter(z => z && !z.dead).map(z => ({ type: z.Zombie_Type || null, coopType: z.__coopType || null, lane: (z.lIndex != null ? z.lIndex : (z.inLane && z.inLane.LaneIndex)), armors: (z.armors || []).map(a => ({ id: (M.ArmorEnum && M.ArmorEnum[a.ID] != null) ? M.ArmorEnum[a.ID] : (a.ID != null ? a.ID : (a.Zombie_Armor_Type != null ? a.Zombie_Armor_Type : null)), rawId: a.ID != null ? a.ID : null, stage: a.stage != null ? a.stage : null, hp: a.health != null ? Math.round(a.health) : null })) })); } catch (e) { return { err: String(e) }; } });
}
async function playerInfo(page) {
  return page.evaluate(() => { try { const PP = window.__coop.modules.AllPlayerProperties; const cur = PP.currentPlayer; let raw = ''; try { raw = localStorage.getItem('PvZ2_PlayerProperties') || ''; } catch (e) {} let hostRaw = ''; try { hostRaw = window.__coop.state().lastPP || ''; } catch (e) {} return { name: cur && cur.name, coin: cur && cur.coin, gem: cur && cur.gem, plantCount: cur && cur.plantProps ? Object.keys(cur.plantProps).length : -1, plantProps: cur && cur.plantProps ? Object.fromEntries(Object.entries(cur.plantProps).filter(([k, v]) => v && Number(v.progress) > 0).map(([k, v]) => [k, v.progress])) : null, upgrades: cur && cur.player_upgrades ? (Array.isArray(cur.player_upgrades) ? cur.player_upgrades.filter(x => x && Number(x.progress) > 0).length : -1) : -1, levelEgypt1: cur && cur.levelProps && cur.levelProps.egypt1 ? cur.levelProps.egypt1.progress : null, rawLen: raw.length, raw }; } catch (e) { return { err: String(e) }; } });
}
async function labels(page) {
  return page.evaluate(() => { try {
    const A = window.__coop.modules.AwardScene; const comps = []; const walkA = (n) => { try { const c = n.getComponent(A); if (c) comps.push(c); } catch (e) {} (n.children || []).forEach(walkA); }; walkA(cc.director.getScene()); const a = comps[0]; const g = (n) => { try { const l = n && n.getComponent(cc.Label); return l && l.string || ''; } catch (e) { return ''; } };
    const texts = []; const walkT = (n) => { try { if (n.activeInHierarchy) { const l = n.getComponent(cc.Label); if (l && l.string) texts.push(String(l.string)); } } catch (e) {} (n.children || []).forEach(walkT); }; walkT(cc.director.getScene());
    return { title: g(a && a.titleLabel), name: g(a && a.nameLabel), desc: g(a && a.descriptionLabel), continued: !!(a && a.continued), waiting: !!(a && a.waiting), rewardType: (window.__coop.modules.AwardScene.RewardType) || null, rewardParam: (window.__coop.modules.AwardScene.RewardParam) || null, next: (window.__coop.modules.AwardScene.ForceNextLevel) || null, toMap: !!(window.__coop.modules.AwardScene.ForceToWorldMap), hasComp: !!a, texts: texts.slice(0, 40) };
  } catch (e) { return { err: String(e) }; } });
}
async function enterBattle() {
  const playPos = await nodeFrac(pages.host, "cc.find('Canvas/PlayButton')");
  await realClickFrac(pages.host, playPos.fx, playPos.fy);
  await waitScene(pages.host, 'worldMapScene', 20000);
  await waitEval(pages.guest, () => window.__coop.scene === 'worldMapScene', 20000, 'guest worldmap', 250);
  await sleep(1400);
  const wmPos = await pages.host.evaluate(() => { const wm = window.__coop.modules.WorldMapScene.component.currentWM; const ns = wm.levelNodes || []; let t = ns[0]; for (const n of ns) { const ids = String(n.levelJsonsID || n.levelIDs || n.name || ''); if (ids.includes('egypt1')) { t = n; break; } } const nd = t.getChildByName('listener') || t; const wp = nd.worldPosition; const vis = cc.view.getVisibleSize(); return { fx: wp.x / vis.width, fy: 1 - wp.y / vis.height }; });
  await realClickFrac(pages.host, wmPos.fx, wmPos.fy);
  await waitScene(pages.host, 'inGameScene', 20000);
  await waitEval(pages.guest, () => window.__coop.scene === 'inGameScene', 30000, 'guest inGameScene', 250);
  let ok = false; for (let i = 0; i < 120; i++) { ok = (await Promise.all([pages.host, pages.guest].map(p => p.evaluate(() => { try { const M = window.__coop.modules; const c = M.LevelPlay.component; const cd = M.Cards.component; return !!(c && !c.gameStarted && M.LevelPlay.chooseCardMode && cd && cd.maxSlotCount > 0 && cd.laid); } catch (e) { return false; } })))).every(Boolean); if (ok) break; await sleep(300); }
  if (!ok) throw new Error('chooser not ready');
  await pick4(pages.host); await pick4(pages.guest); await sleep(500); await pages.guest.evaluate(async () => { const LC = await System.import('chunks:///_virtual/levelController.ts'); LC.LevelPlay.component.letsRock(); }); await sleep(700);
  await pages.host.evaluate(async () => { const LC = await System.import('chunks:///_virtual/levelController.ts'); LC.LevelPlay.component.letsRock(); });
  await gameStartedBoth(); await sleep(1200);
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
  pages.host = await mkPage(0, 'r17end', '主机甲|客机乙', { width: 1280, height: 860 });
  pages.guest = await mkPage(1, 'r17end', '主机甲|客机乙', { width: 1000, height: 760 });
  await Promise.all([
    waitEval(pages.host, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 180000, 'host menu', 300),
    waitEval(pages.guest, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 180000, 'guest menu', 300),
  ]);
  await sleep(800);
  await enterBattle();
  // --- natural wave zombies (host speed 1.5x via native toggle, wait up to 45s) ---
  const btn = await pages.host.evaluate(() => { try { const ui = window.__coop.modules.UI.component; const n = ui.s2xButton.node; const wp = n.worldPosition; const vis = cc.view.getVisibleSize(); return { fx: wp.x / vis.width, fy: 1 - wp.y / vis.height }; } catch (e) { return { err: String(e) }; } });
  if (!btn.err) await realClickFrac(pages.host, btn.fx, btn.fy);
  let zH = [], zG = [];
  for (let i = 0; i < 60; i++) {
    await sleep(800);
    zH = await zDump(pages.host); zG = await zDump(pages.guest);
    const hh = Array.isArray(zH) ? zH : []; const gg = Array.isArray(zG) ? zG : [];
    if (hh.length >= 2 && gg.length >= 2) break;
  }
  await sleep(1200); zH = await zDump(pages.host); zG = await zDump(pages.guest);
  log('NATURAL ZOMBIES HOST', JSON.stringify(zH).slice(0, 1500)); log('NATURAL ZOMBIES GUEST', JSON.stringify(zG).slice(0, 1500));
  const normT = (t) => String(t || '').replace(/^RTID\(/, '').replace(/@ZombieTypes\)$/, '').toLowerCase();
  const hInfo = Array.isArray(zH) ? zH : [], gInfo = Array.isArray(zG) ? zG : [];
  const hSig = hInfo.map(z => normT(z.type) + '/' + (z.armors || []).map(a => String(a.id)).sort().join('+')).sort();
  const gSig = gInfo.map(z => normT(z.type) + '/' + (z.armors || []).map(a => String(a.id)).sort().join('+')).sort();
  check('natural wave zombies: guest types AND armor ids match host', hInfo.length > 0 && gInfo.length > 0 && JSON.stringify(hSig) === JSON.stringify(gSig), { hSig, gSig, h: hInfo.slice(0, 6), g: gInfo.slice(0, 6) });
  // --- directed armor zombie: host spawns mummy + egypt_armor1 (cone), guest must recreate armor id ---
  await pages.host.evaluate(async () => { try { const M = window.__coop.modules; const sleepMs = ms => new Promise(r => setTimeout(r, ms)); const lnc = M.Square.getLnC(3, 7); const arr = await lnc.SpawnZombieByZombieType('RTID(mummy@ZombieTypes)', undefined, false, 0.5); const ent = Array.isArray(arr) ? arr[0] : arr; if (!ent) { window.__r17ArmorErr = 'no zombie'; return; } if (typeof ent.addArmor === 'function') { const p = ent.addArmor('egypt_armor1', true); if (p && p.then) await p; } else { window.__r17ArmorErr = 'no addArmor'; } window.__r17ArmorZid = ent.__netId || null; } catch (e) { window.__r17ArmorErr = String(e && e.stack || e); } });
  await sleep(2600);
  const zaH = await zDump(pages.host), zaG = await zDump(pages.guest);
  const armorH = (Array.isArray(zaH) ? zaH : []).map(z => ({ type: normT(z.type), armors: (z.armors || []).map(a => String(a.id || a.type || '')) })).filter(z => z.armors.length > 0);
  const armorG = (Array.isArray(zaG) ? zaG : []).map(z => ({ type: normT(z.type), armors: (z.armors || []).map(a => String(a.id || a.type || '')) })).filter(z => z.armors.length > 0);
  const armorErr = await pages.host.evaluate(() => window.__r17ArmorErr || null);
  log('ARMORED ZOMBIE', JSON.stringify({ armorH, armorG, armorErr }));
  check('guest mirror recreates host starting armor (egypt_armor1) for the same zombie type', !armorErr && armorH.length > 0 && armorG.length > 0 && JSON.stringify(armorH.map(x => x.armors).sort()) === JSON.stringify(armorG.map(x => x.armors).sort()), { armorH, armorG, armorErr });
  // --- reward sync: force native victory path on host ---
  const preReward = await pages.host.evaluate(() => { try { const M = window.__coop.modules; const c = M.LevelPlay.component; const ld = c.levelDefinition || {}; const ui = M.UI.component; return { firstType: ld.FirstRewardType || null, firstParam: ld.FirstRewardParam || null, forceNext: ld.ForceNextLevel || null, forceMap: !!ld.ForceToWorldMap, levelId: window.__coop.state().currentLevelId, prog: ld.id || null, uiAward: !!ui.awardScene }; } catch (e) { return { err: String(e) }; } });
  log('PRE REWARD', JSON.stringify(preReward));
  await pages.host.evaluate(() => { try { const c = window.__coop.modules.LevelPlay.component; c.victory(); } catch (e) { window.__r17VictoryErr = String(e && e.stack || e); } });
  await sleep(1800);
  const postVictory = { h: await dump(pages.host), g: await dump(pages.guest) };
  const awardCap = await pages.host.evaluate(() => { try { const M = window.__coop.modules; const ui = M.UI.component; const c = M.LevelPlay.component; const a = M.AwardScene || {}; const s = window.__coop.state(); return { won: !!c.gameWon, uiAwardScene: !!ui.awardScene, staticType: a.RewardType != null ? a.RewardType : null, staticParam: a.RewardParam != null ? a.RewardParam : null, hostAward: s.hostAward || null, victoryErr: window.__r17VictoryErr || null }; } catch (e) { return { err: String(e) }; } });
  log('AWARD CAPTURE', JSON.stringify(awardCap));
  check('host victory sets AwardScene reward statics and coop captures hostAward', !!(awardCap.hostAward && (awardCap.hostAward.type || awardCap.uiAwardScene)), awardCap);
  const pHostWin = await playerInfo(pages.host), pGuestWin = await playerInfo(pages.guest);
  log('PLAYER WIN', JSON.stringify({ h: { coin: pHostWin.coin, gem: pHostWin.gem, plants: pHostWin.plantCount, level: pHostWin.levelEgypt1 }, g: { coin: pGuestWin.coin, gem: pGuestWin.gem, plants: pGuestWin.plantCount, level: pGuestWin.levelEgypt1 } }));
  // trigger native exit route (as native victoryExit tween would)
  await pages.host.evaluate(() => { try { const ui = window.__coop.modules.UI.component; ui.exitNextTick = true; ui.nextLevel = true; } catch (e) { window.__r17ExitErr = String(e); } });
  let awardOk = false; for (let i = 0; i < 80; i++) { const ok = (await Promise.all([pages.host, pages.guest].map(p => p.evaluate(() => window.__coop.scene === 'awardScene')))).every(Boolean); if (ok) { awardOk = true; break; } await sleep(300); }
  await sleep(2500);
  try { await pages.host.screenshot({ path: path.join(HERE, 'shots', 'probe-r17-award-host.png') }); await pages.guest.screenshot({ path: path.join(HERE, 'shots', 'probe-r17-award-guest.png') }); } catch (e) {}
  log('AWARD SCENES', JSON.stringify({ awardOk, hScene: await pages.host.evaluate(() => window.__coop.scene), gScene: await pages.guest.evaluate(() => window.__coop.scene), hLabels: await labels(pages.host), gLabels: await labels(pages.guest) }));
  const lh = await labels(pages.host), lg = await labels(pages.guest);
  check('both enter awardScene with same native reward labels (no placeholder mismatch)', awardOk && lh && lg && lh.title === lg.title && lh.name === lg.name && lh.desc === lg.desc && (lh.title.length + lh.name.length + lh.desc.length) > 10, { lh, lg });
  // wait save apply
  await sleep(1500);
  const pHostAw = await playerInfo(pages.host), pGuestAw = await playerInfo(pages.guest);
  const hAwRaw = pHostAw.raw, gAwRaw = pGuestAw.raw;
  log('SAVE AFTER AWARD', JSON.stringify({ h: { plants: pHostAw.plantProps, coin: pHostAw.coin, gem: pHostAw.gem, len: pHostAw.rawLen }, g: { plants: pGuestAw.plantProps, coin: pGuestAw.coin, gem: pGuestAw.gem, len: pGuestAw.rawLen }, sameRaw: hAwRaw === gAwRaw }));
  check('guest memory + localStorage mirror host save after reward (plant ownership, currency identical)', pHostAw.plantProps && pGuestAw.plantProps && JSON.stringify(pHostAw.plantProps) === JSON.stringify(pGuestAw.plantProps) && pHostAw.coin === pGuestAw.coin && pHostAw.gem === pGuestAw.gem && hAwRaw === gAwRaw, { hPlants: pHostAw.plantProps, gPlants: pGuestAw.plantProps, hCoin: pHostAw.coin, gCoin: pGuestAw.coin, sameRaw: hAwRaw === gAwRaw });
  // host continue award -> both follow next scene
  const nextBefore = await pages.host.evaluate(() => { try { const A = window.__coop.modules.AwardScene; return { next: A.ForceNextLevel || null, toMap: !!A.ForceToWorldMap }; } catch (e) { return { err: String(e) }; } });
  await pages.host.evaluate(() => { try { const A = window.__coop.modules.AwardScene; const comps = []; const walkA = (n) => { try { const c = n.getComponent(A); if (c) comps.push(c); } catch (e) {} (n.children || []).forEach(walkA); }; walkA(cc.director.getScene()); const a = comps[0]; if (a && typeof a.runflow === 'function') a.runflow(); else if (a && typeof a.continue === 'function') a.continue(); } catch (e) { window.__r17ContErr = String(e); } });
  let bothLeft = false; for (let i = 0; i < 80; i++) { const st = await Promise.all([pages.host, pages.guest].map(p => p.evaluate(() => ({ scene: window.__coop.scene, ended: window.__coop.ended || null })))); if (st[0].scene !== 'awardScene' && st[1].scene !== 'awardScene' && st[0].scene === st[1].scene) { bothLeft = true; break; } await sleep(300); }
  await sleep(1500);
  const afterAward = await Promise.all([pages.host, pages.guest].map(p => p.evaluate(() => ({ scene: window.__coop.scene, level: window.__coop.state().currentLevelId, ended: window.__coop.ended || null, contErr: window.__r17ContErr || null }))));
  log('AFTER AWARD CONTINUE', JSON.stringify({ nextBefore, bothLeft, after: afterAward }));
  check('host native award continue -> guest follows same next scene/level without stale end overlay', bothLeft && afterAward[0].scene === afterAward[1].scene && !afterAward[1].ended, { nextBefore, bothLeft, after: afterAward });
  // --- store purchase + persistence ---
  // deterministic purchase fixture: enough currency and jalapeno reset to unowned so a plant can be bought in the Gem tab
  await pages.host.evaluate(async () => { try { const P = window.__coop.modules.AllPlayerProperties; const pp = P.currentPlayer; pp.gem = 500; pp.coin = 9000; let jpProg = null; try { const PFM = await System.import('chunks:///_virtual/Plants.ts'); const PFL = Object.values(PFM).find(v => v && typeof v.getPlantEnumByCodename === 'function'); const a = PFL.getPlantEnumByCodename('jalapeno'); const jp = P.getPlantProgressByID(a); if (jp) { jp.progress = 0; jpProg = jp.progress; window.__r17JpEnum = a; } } catch (e) { window.__r17JpErr = String(e); } P.savePP(); window.__r17AfterReset = { gem: P.currentPlayer.gem, coin: P.currentPlayer.coin, jpProg, keys: Object.keys(pp.plantProps || {}) }; } catch (e) { window.__r17CurErr = String(e); } });
  await sleep(1500);
  // go to store via API on host (same as clicking Store button) and let guest follow
  await pages.host.evaluate(async () => { const M = window.__coop.modules; try { if (M.KeyListener && M.KeyListener.GoToStore) M.KeyListener.GoToStore(); else if (M.Store) M.KeyListener.GoToScene('storeScene'); } catch (e) { window.__r17StoreErr = String(e); } });
  await sleep(2500);
  let storeOk = false; for (let i = 0; i < 60; i++) { const ok = (await Promise.all([pages.host, pages.guest].map(p => p.evaluate(() => window.__coop.scene === 'storeScene')))).every(Boolean); if (ok) { storeOk = true; break; } await sleep(300); }
  log('STORE SCENES', storeOk, await pages.host.evaluate(() => window.__coop.scene), await pages.guest.evaluate(() => window.__coop.scene));
  await pages.host.evaluate(async () => { try { const M = window.__coop.modules; const st = M.Store.component; if (st.switchToPlants) st.switchToPlants(); else if (st.switchToUpgrades) {} } catch (e) { window.__r17StoreErr = String(e && e.stack || e); } });
  await sleep(1800);
  const buyRes = await pages.host.evaluate(async () => {
    try {
      const M = window.__coop.modules; const st = M.Store.component; const P = M.AllPlayerProperties; const SC = cc.js.getClassByName('StoreCommodity'); const PFM = await System.import('chunks:///_virtual/Plants.ts'); const PFL = Object.values(PFM).find(v => v && typeof v.getPlantEnumByCodename === 'function');
      const sleepMs = ms => new Promise(r => setTimeout(r, ms));
      const tabs = [['Gem', 'switchToGem'], ['Plants', 'switchToPlants'], ['Coin', 'switchToCoin']];
      for (const [tabName, fn] of tabs) {
        if (typeof st[fn] !== 'function') continue;
        try { st[fn](); } catch (e) { continue; }
        for (let i = 0; i < 60 && st.waiting; i++) await sleepMs(250);
        await sleepMs(900);
        const found = []; const walk = (n) => { try { const c = n.getComponent(SC); if (c && c.currentCommodity) found.push(c); } catch (e) {} (n.children || []).forEach(walk); }; walk(st.node);
        window.__r17Tabs = (window.__r17Tabs || []).concat([{ tab: tabName, waiting: st.waiting, found: found.length, names: found.slice(0, 6).map(c => c.currentCommodity && (c.currentCommodity.CommodityType + ':' + c.currentCommodity.CommodityName + ':' + c.currentCommodity.CurrencyType + ':' + c.currentCommodity.CurrencyRequired + ':so' + c.soldout)) }]);
        for (const c of found) {
          const d = c.currentCommodity;
          if (d.CommodityType !== 'plant') continue;
          let prog = 0; try { const en = PFL.getPlantEnumByCodename(d.CommodityName); prog = Number(P.getPlantProgressByID(en)?.progress) || 0; } catch (e) {}
          if (prog > 0) continue;
          if (tabName === 'Plants') { window.__r17PlantDbg = (window.__r17PlantDbg || []).concat([{ name: d.CommodityName, prog, so: c.soldout, unlocked: (typeof c.unlockable === 'function' ? !!c.unlockable() : null), cur: d.CurrencyType, cost: d.CurrencyRequired, gem: P.currentPlayer.gem }]); }
          if (typeof c.unlockable === 'function' && !c.unlockable()) continue;
          const pp0 = P.currentPlayer; const before = { coin: pp0.coin, gem: pp0.gem, name: d.CommodityName, cur: d.CurrencyType, cost: d.CurrencyRequired, tab: tabName };
          let ret; try { ret = c.buy(); if (ret && typeof ret.then === 'function') await ret; } catch (e) { return { err: String(e && e.stack || e), before }; }
          await sleepMs(800);
          const pp1 = P.currentPlayer;
          return { bought: before.name, tab: tabName, before: { coin: before.coin, gem: before.gem }, after: { coin: pp1.coin, gem: pp1.gem }, progress: (() => { try { return P.getPlantProgressByID(PFL.getPlantEnumByCodename(before.name)).progress; } catch (e) { return null; } })() };
        }
      }
      return { err: 'no unlockable plant commodity found in any tab', tabs: window.__r17Tabs || [], plantDbg: window.__r17PlantDbg || [], jpErr: window.__r17JpErr || null, jpEnum: window.__r17JpEnum || null, afterReset: window.__r17AfterReset || null };
    } catch (e) { return { err: String(e && e.stack || e) }; }
  });
  log('STORE BUY', JSON.stringify(buyRes).slice(0, 1200));
  await sleep(2500);
  const pBuyH = await playerInfo(pages.host), pBuyG = await playerInfo(pages.guest);
  log('SAVE AFTER BUY', JSON.stringify({ h: { coin: pBuyH.coin, gem: pBuyH.gem, n: pBuyH.plantCount, plants: pBuyH.plantProps && Object.keys(pBuyH.plantProps).length }, g: { coin: pBuyG.coin, gem: pBuyG.gem, n: pBuyG.plantCount, plants: pBuyG.plantProps && Object.keys(pBuyG.plantProps).length }, sameRaw: pBuyH.raw === pBuyG.raw }));
  check('store purchase by host syncs plant ownership + currency to guest memory/localStorage (identical save blob)', !buyRes.err && !buyRes.bought ? false : !!(buyRes.bought && pBuyG.plantProps && pBuyG.plantProps[buyRes.bought] && pBuyH.plantProps && pBuyH.plantProps[buyRes.bought] && pBuyH.coin === pBuyG.coin && pBuyH.gem === pBuyG.gem && pBuyH.raw === pBuyG.raw), { buyRes, hCoin: pBuyH.coin, gCoin: pBuyG.coin, hPlant: pBuyH.plantProps && buyRes.bought ? pBuyH.plantProps[buyRes.bought] : null, gPlant: pBuyG.plantProps && buyRes.bought ? pBuyG.plantProps[buyRes.bought] : null, sameRaw: pBuyH.raw === pBuyG.raw });
  // guest reload persistence
  await pages.guest.reload({ waitUntil: 'domcontentloaded' });
  await waitEval(pages.guest, () => window.__coop && window.__coop.ready === true, 120000, 'guest reload ready', 300);
  await sleep(2200);
  const pReload = await playerInfo(pages.guest);
  log('GUEST RELOAD', JSON.stringify({ coin: pReload.coin, gem: pReload.gem, bought: buyRes.bought ? (pReload.plantProps && pReload.plantProps[buyRes.bought] || null) : null, plants: pReload.plantProps && Object.keys(pReload.plantProps).length, sameRaw: pReload.raw === pBuyH.raw }));
  check('guest reload from room-save keeps purchased plant + coin/gem identical to host', !!(buyRes.bought && pReload.plantProps && pReload.plantProps[buyRes.bought] && pReload.coin === pBuyH.coin && pReload.gem === pBuyH.gem && pReload.raw === pBuyH.raw), { bought: buyRes.bought, coin: pReload.coin, gem: pReload.gem, plant: buyRes.bought && pReload.plantProps ? pReload.plantProps[buyRes.bought] : null, sameRaw: pReload.raw === pBuyH.raw });
  check('no page errors', info.extras.pageErrors.length === 0, info.extras.pageErrors);
  const ok = checks.every(c => c.pass);
  try { fs.writeFileSync(path.join(OUT_DIR, 'probe-r17-end-result.json'), JSON.stringify({ ok, checks, verifiedAt: new Date().toISOString(), pageErrors: info.extras.pageErrors }, null, 2)); } catch (e) {}
  log('RESULT ' + (ok ? 'PASS' : 'FAIL') + ' · checks ' + checks.filter(c => c.pass).length + '/' + checks.length);
  if (!ok) process.exitCode = 1;
}
try { await main(); } catch (e) { console.error('FATAL', e && e.stack || e); process.exitCode = 1; } finally { try { await browser?.close(); } catch (e) {} try { serve?.close(); } catch (e) {} try { relay?.kill(); } catch (e) {} }
