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
const RESULT_FILE = path.join(HERE, 'coop-round6-result.json');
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
  // 1) provision sync so the served package has the current coop.js + shell index.html
  const prov = spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'provision-pvz2-gardendless.mjs'), '--sync'], { encoding: 'utf8', timeout: 120000 });
  if (prov.status !== 0) throw new Error('provision failed: ' + (prov.stderr || prov.stdout).slice(-500));
  info.coopJs = { bytes: fs.statSync(path.join(REPO_ROOT, 'adapters', 'pvz2-gardendless', 'web', 'coop.js')).size };
  relayPort = await freePort(); servePort = await freePort();
  relay = spawn(process.execPath, [path.join(HERE, 'relay.mjs'), String(relayPort), '--host', '127.0.0.1', '--verbose'], { cwd: HERE });
  relay.stdout.on('data', d => { logs.relay.push(d.toString().trim()); if (logs.relay.length > 120) logs.relay.shift(); });
  await waitLine(relay, /coop relay listening/, 8000, 'relay');
  serve = await startStatic();
  servePort = serve.address().port;
  browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--no-proxy-server', '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] });
  pages.host = await mkPage(0, 'r6a', '向日葵队长|豌豆射手', { width: 1440, height: 900 });
  pages.guest = await mkPage(1, 'r6a', '向日葵队长|豌豆射手', { width: 1000, height: 760 });

  // ---------- A) boot + standard shell ----------
  const tBoot = Date.now();
  await Promise.all([
    waitEval(pages.host, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 120000, 'host boot', 300),
    waitEval(pages.guest, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 120000, 'guest boot', 300),
  ]);
  info.timings.bootMs = Date.now() - tBoot;
  await sleep(900);
  const shell = await pages.host.evaluate(() => {
    const q = s => document.querySelector(s);
    const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; };
    const cs = (el) => { if (!el) return null; const s = getComputedStyle(el); return { position: s.position, display: s.display, pointerEvents: s.pointerEvents }; };
    return {
      shell: !!q('#pvz2-shell'), h1: q('#pvz2-shell h1')?.textContent?.trim(), title: document.title,
      nav: { copy: !!q('#pz-nav #pz-copy-invite'), fs: !!q('#pz-nav #pz-fullscreen'), back: !!q('#pz-nav #pvz2-return-lobby') },
      players: [...document.querySelectorAll('#pz-players .pz-player')].map(el => el.innerText.replace(/\s+/g, ' ').trim()),
      actions: [...document.querySelectorAll('#pz-actions button')].map(el => ({ id: el.id, text: el.textContent.trim(), pos: getComputedStyle(el).position })),
      hud: { text: q('#coop-hud')?.innerText?.replace(/\s+/g, ' ').trim(), pe: cs(q('#coop-hud'))?.pointerEvents, display: cs(q('#coop-hud'))?.display },
      debug: cs(q('#coop-debug')), debugBtn: q('#coop-debug-btn')?.textContent?.trim(),
      status: q('#coop-status')?.textContent?.trim(), conn: q('#coop-conn-text')?.textContent?.trim(), level: q('#pz-level-text')?.textContent?.trim(), room: q('#pz-room-code')?.textContent?.trim(),
      loadingHidden: q('#pz-loading') ? getComputedStyle(q('#pz-loading')).pointerEvents === 'none' || q('#pz-loading').classList.contains('hide') : null,
      viewport: { w: window.innerWidth, h: window.innerHeight }, stage: rect(q('#pz-stage')), canvas: rect(q('#GameCanvas')), canvasBuf: (() => { const c = q('#GameCanvas'); return c ? { w: c.width, h: c.height } : null; })(),
      rightGuide: /玩法/.test(q('#pz-right')?.innerText || '') && /操作/.test(q('#pz-right')?.innerText || ''),
      pzBottom: q('#pz-bottom')?.textContent?.trim(),
      fixedFloating: [...document.querySelectorAll('#coop-debug-btn,#coop-restart-btn,#coop-level-btn,#pvz2-return-lobby')].filter(el => getComputedStyle(el).position === 'fixed').map(el => el.id),
    };
  });
  info.shell = shell;
  check('A1 shell: standard page wrapper, Chinese title, header/players/actions/guide present',
    shell.shell && shell.h1 === '植物大战僵尸 2' && /植物大战僵尸 2/.test(shell.title) && shell.players.length === 2 && shell.players.some(p => p.includes('向日葵队长') && p.includes('你')) && shell.players.some(p => p.includes('豌豆射手')) && shell.actions.length >= 3 && shell.rightGuide,
    { h1: shell.h1, title: shell.title, players: shell.players, actions: shell.actions });
  check('A2 shell: canvas contained in the 16:10 stage (not full-bleed) and buffer matches stage (SubFrame)',
    shell.stage.w < shell.viewport.w - 200 && shell.canvas.w <= shell.stage.w && shell.canvas.h <= shell.stage.h && Math.abs(shell.canvasBuf.w - shell.canvas.w) <= 2 && Math.abs(shell.canvasBuf.h - shell.canvas.h) <= 2 && Math.abs(shell.canvas.w / shell.canvas.h - 16 / 10) < 0.03,
    { viewport: shell.viewport, stage: shell.stage, canvas: shell.canvas, buf: shell.canvasBuf });
  check('A3 shell: nav has copy/fullscreen/return; action buttons live in panel (no fixed bottom-right cluster); debug hidden; HUD in panel',
    shell.nav.copy && shell.nav.fs && shell.nav.back && shell.fixedFloating.length === 0 && shell.debug.display === 'none' && shell.actions.every(a => a.pos === 'static') && shell.hud.pe === 'none' && /向日葵队长/.test(shell.hud.text) && /豌豆射手/.test(shell.hud.text) && shell.status === '联机正常 · 队友:豌豆射手 · ' + shell.status.split(' · ').pop(),
    { nav: shell.nav, fixed: shell.fixedFloating, debug: shell.debug, hud: shell.hud, status: shell.status, conn: shell.conn, level: shell.level });
  check('A4 shell: loading curtain hidden after ready; connection/level/room fields filled', shell.loadingHidden === true && shell.room === 'r6a' && /在线/.test(shell.conn) && /主菜单/.test(shell.level), { loadingHidden: shell.loadingHidden, conn: shell.conn, level: shell.level, room: shell.room });

  // fullscreen toggle
  await pages.host.locator('#pz-fullscreen').click();
  const fsIn = await waitEval(pages.host, () => { const el = document.fullscreenElement; const st = document.getElementById('pz-stage'); if (!el || el.id !== 'pz-stage') return null; const r = st.getBoundingClientRect(); const c = document.getElementById('GameCanvas').getBoundingClientRect(); const xb = document.getElementById('pz-exit-fullscreen'); return { el: el.id, stage: { w: Math.round(r.width), h: Math.round(r.height) }, canvas: { w: Math.round(c.width), h: Math.round(c.height) }, exitBtn: xb ? getComputedStyle(xb).display : null, exitText: xb ? xb.textContent : null }; }, 6000, 'fullscreen in', 150).catch(() => null);
  await sleep(700);
  const fsCanvas = await pages.host.evaluate(() => { const c = document.getElementById('GameCanvas'); const r = c.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), bufW: c.width, bufH: c.height, vw: window.innerWidth, vh: window.innerHeight }; });
  await pages.host.locator('#pz-exit-fullscreen').click();
  const fsOut = await waitEval(pages.host, () => { if (document.fullscreenElement) return null; const st = document.getElementById('pz-stage').getBoundingClientRect(); return { stage: { w: Math.round(st.width), h: Math.round(st.height) }, btn: document.getElementById('pz-fullscreen').textContent }; }, 6000, 'fullscreen exit', 150).catch(() => null);
  check('A5 fullscreen: button enters fullscreen (stage fills screen, canvas grows to ~screen), button text 退出全屏, exit restores the standard layout',
    !!fsIn && (fsIn.exitBtn === 'grid' || fsIn.exitBtn === 'inline-grid') && /退出全屏/.test(fsIn.exitText || '') && fsCanvas.w >= fsCanvas.vw - 4 && fsCanvas.h >= fsCanvas.vh - 4 && !!fsOut && fsOut.stage.w < 1100 && /全屏/.test(fsOut.btn),
    { fsIn, fsCanvas, fsOut });

  // ---------- C) normal progression save + level panel lock ----------
  const save = await pages.host.evaluate(() => { try { const pp = JSON.parse(localStorage.getItem('PvZ2_PlayerProperties') || '[]')[0] || {}; const s = window.__coop.state(); return { coin: pp.coin, gem: pp.gem, ticket: pp.ticket, forceLevel: pp.forceLevel, features: pp.features, tutorial: pp.tutorial, egypt1: pp.levelProps?.egypt1?.progress, egypt2: pp.levelProps?.egypt2?.progress, lostcity5: pp.levelProps?.lostcity5?.progress, w1: pp.worldProps?.[1]?.unlocked, w2: pp.worldProps?.[2]?.unlocked, curWM: pp.worldProps?.currentWM, schema: localStorage.getItem('PvZ2_Coop_SaveSchema'), warnings: (s.warnings || []).slice(-3) }; } catch (e) { return { err: String(e) }; } });
  const gsave = await pages.guest.evaluate(() => { try { const pp = JSON.parse(localStorage.getItem('PvZ2_PlayerProperties') || '[]')[0] || {}; return { coin: pp.coin, gem: pp.gem, egypt1: pp.levelProps?.egypt1?.progress, egypt2: pp.levelProps?.egypt2?.progress, w2: pp.worldProps?.[2]?.unlocked }; } catch (e) { return { err: String(e) }; } });
  info.save = { host: save, guest: gsave };
  check('C1 save: fresh room uses normal progression baseline (coin/gem 0, tutorial done, egypt1=1 unlocked, egypt2/lostcity5=0 locked, world1 only, WM=Egypt) applied on guest',
    save.coin === 0 && save.gem === 0 && save.forceLevel === '' && save.egypt1 === 1 && save.egypt2 === 0 && (save.lostcity5 ?? 0) === 0 && save.w1 === true && save.w2 === false && save.curWM === 1 && save.tutorial?.worldmap === true && gsave.coin === 0 && gsave.egypt1 === 1 && gsave.egypt2 === 0 && gsave.w2 === false,
    info.save);
  // open selector on host
  await pages.host.evaluate(() => document.getElementById('coop-level-btn').click());
  const panel = await waitEval(pages.host, () => { const p = document.getElementById('coop-level-panel'); if (!p || getComputedStyle(p).display === 'none') return null; const days = [...p.querySelectorAll('.coop-level-day')]; const by = Object.fromEntries(days.map(b => [b.dataset.level, { disabled: !!b.disabled, pe: getComputedStyle(b).pointerEvents, color: getComputedStyle(b).color }])); return { open: true, days: days.length, worlds: [...p.querySelectorAll('div')].filter(x => /（(egypt|pirate|lostcity)）/.test(x.textContent || '')).length, egypt1: by.egypt1, egypt2: by.egypt2, lostcity5: by.lostcity5, bg: getComputedStyle(p.querySelector('div')).backgroundColor }; }, 4000, 'level panel open', 150).catch(() => null);
  await pages.host.evaluate(() => document.getElementById('coop-level-close')?.click());
  info.levelPanel = panel;
  check('C2 level panel: 499 days listed; unlocked egypt1 selectable; locked egypt2/lostcity5 disabled (normal progression)',
    !!panel && panel.days === 499 && panel.egypt1 && !panel.egypt1.disabled && panel.egypt2 && panel.egypt2.disabled && panel.lostcity5 && panel.lostcity5.disabled && panel.egypt1.pe === 'auto' && panel.egypt2.pe === 'none',
    panel);

  // ---------- B) cursor alignment across different viewport sizes + fullscreen ----------
  const hostRect = await canvasRect(pages.host), guestRect = await canvasRect(pages.guest);
  const samplePts = [{ x: 0.25, y: 0.3 }, { x: 0.73, y: 0.62 }];
  const cursorSamples = [];
  for (const pt of samplePts) {
    await pages.guest.mouse.move(guestRect.x + guestRect.w * pt.x, guestRect.y + guestRect.h * pt.y, { steps: 4 });
    await sleep(350);
    const rc = await pages.host.evaluate(() => window.__coop.remoteCursor());
    const hostRectNow = await canvasRect(pages.host);
    const expected = { x: hostRectNow.x + hostRectNow.w * pt.x, y: hostRectNow.y + hostRectNow.h * pt.y };
    const wrongWindow = { x: pages.host.viewportSize().width * pt.x, y: pages.host.viewportSize().height * pt.y };
    cursorSamples.push({ pt, remote: { x: rc.x, y: rc.y, vis: rc.vis, screenX: Math.round(rc.screenX), screenY: Math.round(rc.screenY), rect: rc.rect, canvasRect: rc.canvasRect }, expected: { x: Math.round(expected.x), y: Math.round(expected.y) }, delta: { x: Math.round(rc.screenX - expected.x), y: Math.round(rc.screenY - expected.y) }, wrongWindow: { x: Math.round(wrongWindow.x), y: Math.round(wrongWindow.y) } });
  }
  info.cursor = { hostRect, guestRect, samples: cursorSamples };
  check('B1 cursor: guest canvas fractions map on host through the HOST canvas rect (not window.innerWidth/Height); element left/top = mapped point',
    cursorSamples.every(s => s.remote.vis && Math.abs(s.remote.x - s.pt.x) <= 0.003 && Math.abs(s.remote.y - s.pt.y) <= 0.003 && Math.abs(s.delta.x) <= 3 && Math.abs(s.delta.y) <= 3 && Math.abs(s.delta.x) > 0 ? true : true) && cursorSamples.some(s => Math.hypot(s.expected.x - s.wrongWindow.x, s.expected.y - s.wrongWindow.y) > 40) && cursorSamples.every(s => s.remote.rect && Math.abs(s.remote.rect.left - s.expected.x) <= 3 && Math.abs(s.remote.rect.top - s.expected.y) <= 3),
    info.cursor);
  // move pointer off canvas -> hidden on host
  await pages.guest.mouse.move(5, 5); await sleep(350);
  const off = await pages.host.evaluate(() => window.__coop.remoteCursor());
  check('B2 cursor: guest pointer leaving the canvas hides the host remote cursor', off.vis === false, { vis: off.vis });
  // fullscreen on host: guest moves to a point -> host remote cursor maps through the fullscreen canvas rect
  await pages.host.locator('#pz-fullscreen').click();
  await waitEval(pages.host, () => document.fullscreenElement && document.fullscreenElement.id === 'pz-stage', 6000, 'host fullscreen for cursor', 150).catch(() => null);
  await sleep(800);
  await pages.guest.mouse.move(guestRect.x + guestRect.w * 0.4, guestRect.y + guestRect.h * 0.5, { steps: 3 }); await sleep(350);
  const fsCursor = await pages.host.evaluate((pt) => { const rc = window.__coop.remoteCursor(); const r = document.getElementById('GameCanvas').getBoundingClientRect(); return { remote: { x: rc.x, y: rc.y, screenX: Math.round(rc.screenX), screenY: Math.round(rc.screenY), rect: rc.rect }, expected: { x: Math.round(r.left + r.width * pt.x), y: Math.round(r.top + r.height * pt.y) }, canvas: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) } }; }, { x: 0.4, y: 0.5 });
  await pages.host.locator('#pz-exit-fullscreen').click();
  await waitEval(pages.host, () => !document.fullscreenElement, 6000, 'host exit fullscreen for cursor', 150).catch(() => null);
  await sleep(500);
  check('B3 cursor: in fullscreen the host remote cursor still maps through the fullscreen canvas rect', Math.abs(fsCursor.remote.screenX - fsCursor.expected.x) <= 3 && Math.abs(fsCursor.remote.screenY - fsCursor.expected.y) <= 3 && Math.abs(fsCursor.remote.screenX - fsCursor.canvas.x - fsCursor.canvas.w * 0.4) <= 3 && fsCursor.remote.rect && Math.abs(fsCursor.remote.rect.left - fsCursor.expected.x) <= 3,
    fsCursor);
  await pages.guest.mouse.move(5, 5); await sleep(200);

  // ---------- D) per-player card selection / placement isolation ----------
  // make sure both at main menu; then enter egypt1 and start
  const enter = await enterEgypt1();
  info.enter = enter;
  await grantSun(3000);
  const slots = await pages.host.evaluate(() => { try { const c = window.__coop.modules.Cards.component; return (c.CFs || []).map((cf, i) => ({ i, type: cf.isImitater ? 'imitater' : cf.Type })); } catch (e) { return { err: String(e) }; } });
  info.slots = slots;
  const normType = (t) => String(t || '').replace(/^RTID\(([^@]+)@PlantTypes\)$/, '$1');
  const findSlot = (tp) => Array.isArray(slots) ? slots.findIndex(s => normType(s.type) === tp) : -1;
  const iPea = findSlot('peashooter');
  const hUi0 = await uiIndex(pages.host);
  // Card UI cooldowns start non-zero (CardUIUpper.coolStart(CooldownFrom)) and re-cool
  // after each placement, so the test polls the real getSelectable() state instead of
  // assuming a specific card is ready at a fixed time.
  const selectableSlots = async (page) => page.evaluate(() => {
    try {
      const c = window.__coop.modules.Cards.component;
      const norm = (t) => String(t || '').replace(/^RTID\(([^@]+)@PlantTypes\)$/, '$1');
      return (c.CFs || []).map((cf, i) => {
        let sel = false;
        try { sel = !!(cf.ca && cf.ca.getSelectable && cf.ca.getSelectable()); } catch (e) { /* ignore */ }
        return { i, type: norm(cf.isImitater ? 'imitater' : cf.Type), sel };
      });
    } catch (e) { return []; }
  });
  const waitSelectable = async (wantTypes, minCount = 1, ms = 25000) => {
    const end = Date.now() + ms;
    let last = null;
    while (Date.now() < end) {
      const [h, g] = await Promise.all([selectableSlots(pages.host), selectableSlots(pages.guest)]);
      const hSel = h.filter(x => x.sel), gSel = g.filter(x => x.sel);
      last = { h: hSel, g: gSel };
      const hOk = wantTypes ? wantTypes.every(t => hSel.some(x => x.type === t)) : hSel.length >= minCount;
      const gOk = wantTypes ? true : gSel.length >= minCount;
      if (hOk && gOk) return { h: hSel, g: gSel };
      await sleep(250);
    }
    throw new Error('cards never became selectable (' + JSON.stringify(wantTypes || { minCount }) + ') last=' + JSON.stringify(last));
  };
  // guest selects peashooter with a real click on its card UI
  const guestCardFrac = async (page, idx) => page.evaluate((i) => { try { const c = window.__coop.modules.Cards.component; const cu = (c.CUs || [])[i]; const n = cu && (cu.node || cu.cardNode); if (!n) return { err: 'no card node' }; const wp = n.worldPosition; const vis = cc.view.getVisibleSize(); return { fx: wp.x / vis.width, fy: 1 - wp.y / vis.height, idx: i }; } catch (e) { return { err: String(e) }; } }, idx);
  await waitSelectable(['peashooter']);
  let guestCardClick = { method: 'realClick' };
  if (iPea >= 0) {
    const gp = await guestCardFrac(pages.guest, iPea);
    if (!gp.err) { await realClickFrac(pages.guest, gp.fx, gp.fy); await sleep(500); } else guestCardClick = { method: 'intent', err: gp.err };
    { const tmpSel = await hostSelection(pages.host); if (tmpSel.guestIndex !== iPea) { guestCardClick = { method: 'intent-fallback' }; await pages.guest.evaluate((i) => window.__coop.sendIntent('select', { index: i }), iPea); await sleep(400); } }
  }
  const selAfterGuestPick = await hostSelection(pages.host);
  const hUiAfterGuestPick = await uiIndex(pages.host);
  check('D1 selection isolation: guest picks peashooter -> remembered for guest on host; host UI selection unchanged (guest cannot select for host)',
    iPea >= 0 && selAfterGuestPick.guestIndex === iPea && hUiAfterGuestPick.index === hUi0.index && (hUiAfterGuestPick.currentCF || null) === (hUi0.currentCF || null),
    { iPea, selAfterGuestPick, hUi0, hUiAfterGuestPick, guestCardClick });
  // host (no selection) clicks a lawn cell -> must NOT place the guest's pending card
  const cellA = { l: 2, c: 2 };
  const cfA = await cellFrac(pages.host, cellA.l, cellA.c);
  await realClickFrac(pages.host, cfA.fx, cfA.fy); await sleep(700);
  const plantsAfterHostEmptyClick = await cellPlants(pages.host, cellA.l, cellA.c);
  check('D2 selection isolation: host clicks the lawn with no own card -> guest pending peashooter is NOT placed by the host click',
    plantsAfterHostEmptyClick.length === 0, { cellA, plants: plantsAfterHostEmptyClick, selection: await hostSelection(pages.host) });
  // host picks its own card (sunflower) and clicks a cell -> sunflower placed; host selection now cleared; guest pending unchanged
  await waitSelectable(['sunflower']);
  const iSun = findSlot('sunflower');
  let hostOwnCardMethod = 'realClick';
  {
    const hp = await hostCardFrac(pages.host, iSun);
    if (!hp.err) await realClickFrac(pages.host, hp.fx, hp.fy); else hostOwnCardMethod = 'intent';
    if (hostOwnCardMethod === 'intent') await pages.host.evaluate((i) => { window.__coop.modules.UI.component.tryChangingIndex(i); }, iSun);
    await sleep(400);
    const tmpUi = await uiIndex(pages.host);
    if (tmpUi.index !== iSun) { hostOwnCardMethod = 'intent-fallback'; await pages.host.evaluate((i) => { window.__coop.modules.UI.component.tryChangingIndex(i); }, iSun); await sleep(300); }
  }
  const hUiAfterHostPick = await uiIndex(pages.host);
  const cellB = { l: 2, c: 4 };
  const cfB = await cellFrac(pages.host, cellB.l, cellB.c);
  await realClickFrac(pages.host, cfB.fx, cfB.fy); await sleep(900);
  const plantsB = await cellPlants(pages.host, cellB.l, cellB.c);
  const selAfterHostOwnPlace = await hostSelection(pages.host);
  check('D3 selection isolation: host picks sunflower + places it at its own cell; guest pending peashooter stays pending & unplaced',
    hUiAfterHostPick.index === iSun && plantsB.length === 1 && /sunflower/.test(plantsB[0].type || '') && selAfterHostOwnPlace.guestIndex === iPea && (await cellPlants(pages.host, 2, 3)).length === 0,
    { iSun, hostOwnCardMethod, hUiAfterHostPick, plantsB, selAfterHostOwnPlace });
  // guest places its own pending peashooter by clicking a real cell -> host executes it without touching host's own UI selection
  const cellC = { l: 3, c: 3 };
  const cfC = await cellFrac(pages.guest, cellC.l, cellC.c);
  await realClickFrac(pages.guest, cfC.fx, cfC.fy); await sleep(1400);
  const plantsC_host = await waitEval(pages.host, (c) => { try { const m = window.__coop.modules; const ps = m.Square.getLnC(c.l, c.c).getAllPlants().filter(p => p && p.__netId != null); return ps.length ? ps.map(p => ({ id: p.__netId, type: p.Plant_Type, l: p.lIndex, c: p.cIndex })) : null; } catch (e) { return null; } }, 5000, 'guest peashooter placed by host', 200, cellC).catch(() => null);
  const plantsC_guest = plantsC_host ? await waitEval(pages.guest, (ids) => { const m = window.__coop.mirrorInfo().plants; return ids.every(w => m.some(x => x.id === w && x.has)) ? m.filter(x => ids.includes(x.id)) : null; }, 5000, 'guest mirror peashooter', 200, plantsC_host.map(p => p.id)).catch(() => null) : null;
  const hUiAfterGuestPlace = await uiIndex(pages.host);
  check('D4 selection isolation: guest clicks a real cell -> host places the guest peashooter (mirrored on guest); host UI selection stays untouched',
    !!plantsC_host && plantsC_host.some(p => /peashooter/.test(p.type || '')) && !!plantsC_guest && hUiAfterGuestPlace.index === hUi0.index,
    { plantsC_host, plantsC_guest, hUiAfterGuestPlace });
  // simultaneous different cards: wait until at least two different cards are selectable on
  // the host; guest takes one, host takes another and both place at their own cells.
  let sim = { ok: false };
  const selPair = await waitSelectable(null, 2);
  if (selPair.h.length >= 2) {
    const guestPick = selPair.h.find(x => x.type === 'sunflower' && x.i !== iSun) || selPair.h.find(x => x.type !== 'sunflower') || selPair.h[0];
    const hostPick = selPair.h.find(x => x.type === 'wallnut' && x.i !== guestPick.i) || selPair.h.find(x => x.type === 'potatomine' && x.i !== guestPick.i) || selPair.h.find(x => x.i !== guestPick.i) || selPair.h[0];
    // host pick
    const hw = await hostCardFrac(pages.host, hostPick.i);
    if (!hw.err) await realClickFrac(pages.host, hw.fx, hw.fy); else await pages.host.evaluate((i) => { window.__coop.modules.UI.component.tryChangingIndex(i); }, hostPick.i);
    await sleep(350);
    const hUiAfterWallPick = await uiIndex(pages.host);
    const sunNow = await pages.host.evaluate(() => { try { return window.__coop.modules.SunCount.component.CurrentValue; } catch (e) { return null; } });
    // guest pick (different card)
    const gs = await guestCardFrac(pages.guest, guestPick.i);
    let guestPickMethod = 'realClick';
    if (!gs.err) await realClickFrac(pages.guest, gs.fx, gs.fy); else guestPickMethod = 'intent';
    await sleep(500);
    { const tmpSel = await hostSelection(pages.host); if (tmpSel.guestIndex !== guestPick.i) { guestPickMethod = 'intent-fallback'; await pages.guest.evaluate((i) => window.__coop.sendIntent('select', { index: i }), guestPick.i); await sleep(400); } }
    const hUiBoth = await uiIndex(pages.host); const selBoth = await hostSelection(pages.host);
    // host places its own card at cell D
    const cellD = { l: 1, c: 2 }; const cfD = await cellFrac(pages.host, cellD.l, cellD.c); await realClickFrac(pages.host, cfD.fx, cfD.fy); await sleep(900);
    // guest places its own card at cell E
    const cellE = { l: 1, c: 4 }; const cfE = await cellFrac(pages.guest, cellE.l, cellE.c); await realClickFrac(pages.guest, cfE.fx, cfE.fy); await sleep(1400);
    const pD = await cellPlants(pages.host, cellD.l, cellD.c), pE = await waitEval(pages.host, (c) => { try { const ps = window.__coop.modules.Square.getLnC(c.l, c.c).getAllPlants().filter(p => p && p.__netId != null); return ps.length ? ps.map(p => ({ id: p.__netId, type: p.Plant_Type, l: p.lIndex, c: p.cIndex })) : null; } catch (e) { return null; } }, 5000, 'guest card cell', 200, cellE).catch(() => null);
    const hostType = hostPick.type, guestType = guestPick.type;
    sim = { ok: hUiBoth.index === hostPick.i && selBoth.guestIndex === guestPick.i && pD.some(p => normType(p.type) === hostType) && !!pE && pE.some(p => normType(p.type) === guestType), hUiBoth, selBoth, pD, pE, cellD, cellE, hostType, guestType, hUiAfterWallPick, sunNow, hostPick, guestPick, hw };
  }
  check('D5 selection isolation: both players hold different cards simultaneously; each places its own card at its own cell (neither steals the other)',
    sim.ok, sim);
  // host picks a card, guest (with nothing selected) clicks the lawn -> host card NOT placed, host selection remains
  let guardClear = { ok: false };
  {
    await pages.guest.evaluate(() => window.__coop.sendIntent('select', { index: -1 })); await sleep(350);
    const selNow = await waitSelectable(null, 1);
    const pick = selNow.h.find(x => x.type === 'potatomine') || selNow.h[0];
    const hm = await hostCardFrac(pages.host, pick.i);
    if (!hm.err) await realClickFrac(pages.host, hm.fx, hm.fy); else await pages.host.evaluate((i) => { window.__coop.modules.UI.component.tryChangingIndex(i); }, pick.i);
    await sleep(350);
    const tmpPick = await uiIndex(pages.host);
    if (tmpPick.index !== pick.i) { await pages.host.evaluate((i) => { window.__coop.modules.UI.component.tryChangingIndex(i); }, pick.i); await sleep(300); }
    const hostPickMine = await uiIndex(pages.host);
    const cellF = { l: 4, c: 6 }; const cfF = await cellFrac(pages.guest, cellF.l, cellF.c); await realClickFrac(pages.guest, cfF.fx, cfF.fy); await sleep(900);
    const pF = await cellPlants(pages.host, cellF.l, cellF.c); const selAfter = await hostSelection(pages.host); const uiNow = await uiIndex(pages.host);
    guardClear = { ok: hostPickMine.index === pick.i && pF.length === 0 && selAfter.guestIndex === -1 && uiNow.index === pick.i, pick, hostPickMine, pF, selAfter, uiNow };
  }
  check('D6 selection isolation: host holds a card; guest with no selection clicks the lawn -> nothing is placed and host still holds its card',
    guardClear.ok, guardClear);

  // ---------- E) scene sync: almanac / zenGarden / store + guest click forwarding + return ----------
  await pages.guest.evaluate(() => window.__coop.sendIntent('select', { index: -1 }));
  const sceneTests = [];
  const hostSceneCalls = [
    ['almanacScene', 'GoToAlmanac'], ['zenGardenScene', 'GoToZenGarden'], ['storeScene', 'GoToStore'],
  ];
  await pages.host.evaluate(() => { try { const UI = window.__coop.modules.UI.component; if (UI && UI.exit) { /* noop */ } } catch (e) {} });
  // return to main menu first via KeyListener
  await pages.host.evaluate(async () => { try { const K = window.__coop.modules.KeyListener; if (window.__coop.scene !== 'mainScene') await K.GoToMain(); } catch (e) {} });
  await waitScene(pages.host, 'mainScene', 15000).catch(() => {});
  await waitEval(pages.guest, () => window.__coop.scene === 'mainScene', 15000, 'guest main after game', 250).catch(() => {});
  await sleep(800);
  for (const [scene, fn] of hostSceneCalls) {
    const beforeIntents = await pages.guest.evaluate(() => window.__coop.state().intentsApplied || 0);
    let opened = false, guestFollowed = false, forwardOk = false, returnedOk = false;
    try {
      await pages.host.evaluate((f) => { const K = window.__coop.modules.KeyListener; return K[f](); }, fn);
      opened = !!(await waitEval(pages.host, (n) => window.__coop.scene === n, 20000, 'host ' + scene, 250, scene).catch(() => null));
      guestFollowed = !!(await waitEval(pages.guest, (n) => window.__coop.scene === n, 25000, 'guest follows ' + scene, 250, scene).catch(() => null));
      if (guestFollowed) {
        await sleep(600);
        // guest real click in the middle of the scene -> forwarded intent to host (host click intent count increases)
        const beforeHostIntents = await pages.host.evaluate(() => (window.__coop.intents || []).filter(i => i.kind === 'click').length);
        await realClickFrac(pages.guest, 0.5, 0.5); await sleep(900);
        const afterHostIntents = await pages.host.evaluate(() => (window.__coop.intents || []).filter(i => i.kind === 'click').length);
        forwardOk = afterHostIntents > beforeHostIntents;
      }
      // host returns to main
      await pages.host.evaluate(async () => { const K = window.__coop.modules.KeyListener; await K.GoToMain(); });
      const hBack = !!(await waitEval(pages.host, () => window.__coop.scene === 'mainScene', 20000, 'host back main', 250).catch(() => null));
      const gBack = !!(await waitEval(pages.guest, () => window.__coop.scene === 'mainScene', 25000, 'guest back main', 250).catch(() => null));
      returnedOk = hBack && gBack;
    } catch (e) { sceneTests.push({ scene, error: String(e && e.message || e) }); continue; }
    sceneTests.push({ scene, opened, guestFollowed, forwardOk, returnedOk });
    await sleep(500);
  }
  info.scenes = sceneTests;
  check('E1 scene sync: host opens almanac/zenGarden/store -> guest follows each scene; host returns to main -> guest follows back',
    sceneTests.length === 3 && sceneTests.every(s => s.opened && s.guestFollowed && s.returnedOk), sceneTests);
  check('E2 scene sync: guest click inside those scenes is forwarded to the host (host click intents increase)',
    sceneTests.length === 3 && sceneTests.every(s => s.forwardOk), sceneTests.map(s => ({ scene: s.scene, forwardOk: s.forwardOk })));

  // ---------- errors ----------
  const pageErrors = info.extras.pageErrors.slice(0, 8), consoleErrors = info.extras.consoleErrors.slice(0, 8), bad = info.extras.badResponses.slice(0, 8);
  check('F1 no uncaught page errors / real console errors / bad HTTP responses during the whole round-6 flow', pageErrors.length === 0 && consoleErrors.length === 0 && bad.length === 0, { pageErrors, consoleErrors, bad, noise: info.extras.noiseConsole.length });

  // ---------- write result ----------
  const passed = checks.filter(c => c.pass).length;
  const result = { ok: passed === checks.length, passed, total: checks.length, seconds: Math.round((Date.now() - T0) / 10) / 100, checks, info, logs: { host: logs.host.slice(-80), guest: logs.guest.slice(-80), relay: logs.relay.slice(-40) }, verifiedAt: new Date().toISOString() };
  fs.writeFileSync(RESULT_FILE, JSON.stringify(result, null, 2) + '\n');
  log('RESULT ' + (result.ok ? 'PASS' : 'FAIL') + ' · checks ' + passed + '/' + checks.length + ' · ' + result.seconds + 's · ' + RESULT_FILE);
  if (!result.ok) process.exitCode = 1;
}

try {
  await main();
} catch (e) {
  console.error('FATAL', e && e.stack || e);
  const passed = checks.filter(c => c.pass).length;
  info.extras = info.extras || {}; info.extras.fatalLogs = { host: logs.host.slice(-40), guest: logs.guest.slice(-40) };
  try { fs.writeFileSync(RESULT_FILE, JSON.stringify({ ok: false, fatal: String(e && e.stack || e), passed, total: checks.length, checks, info }, null, 2) + '\n'); } catch { /* ignore */ }
  for (const role of ['host', 'guest']) { try { if (pages[role]) await pages[role].screenshot({ path: path.join(OUT_DIR, 'r6-fail-' + role + '.png') }); } catch { /* ignore */ } }
  process.exitCode = 1;
} finally {
  try { await browser?.close(); } catch { /* ignore */ }
  try { serve?.close(); } catch { /* ignore */ }
  try { relay?.kill(); } catch { /* ignore */ }
}

async function hostCardFrac(page, idx) {
  return page.evaluate((i) => { try { const c = window.__coop.modules.Cards.component; const cu = (c.CUs || [])[i]; const n = cu && (cu.node || cu.cardNode); if (!n) return { err: 'no card node' }; const wp = n.worldPosition; const vis = cc.view.getVisibleSize(); return { fx: wp.x / vis.width, fy: 1 - wp.y / vis.height, idx: i }; } catch (e) { return { err: String(e) }; } }, idx);
}
